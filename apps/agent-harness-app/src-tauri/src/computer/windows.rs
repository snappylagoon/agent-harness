//! Windows window identity and listing. The decisions are pure functions; the Win32 calls under `os` only read facts.
//! Reading the facts of a window needs no UI Automation; the tree is read by `uia_win.rs`.
#![allow(dead_code)]
use super::engine::*;

/// Window id on the wire: `w` and the window handle in hexadecimal.
pub(crate) fn format_window_id(hwnd: isize) -> String {
    format!("w{:x}", hwnd)
}

/// The window handle behind a window id, or None when the text is not one.
pub(crate) fn parse_window_id(window_id: &str) -> Option<isize> {
    let digits = window_id.strip_prefix('w')?;
    if digits.is_empty() || digits.len() > 16 {
        return None;
    }
    isize::from_str_radix(digits, 16).ok()
}

/// Same process id with another creation time: the OS gave the id to a new process.
pub(crate) fn is_reused_pid(granted: &WindowIdentity, live: &WindowIdentity) -> bool {
    granted.process_id == live.process_id && granted.process_creation_time != live.process_creation_time
}

/// True when the live window is the one that was granted.
pub(crate) fn identity_matches(granted: &WindowIdentity, live: &WindowIdentity) -> bool {
    same_window(granted, live) && !is_reused_pid(granted, live)
}

/// A window of an elevated process is out of reach when we are not elevated too.
pub(crate) fn blocks_as_elevated(window_elevated: bool, own_elevated: bool) -> bool {
    window_elevated && !own_elevated
}

/// The elevation of a process from its token probe. A process whose token cannot be read counts as elevated.
pub(crate) fn elevated_from_probe(probe: Option<bool>) -> bool {
    probe.unwrap_or(true)
}

/// Windows FILETIME (100 ns ticks since 1601) to epoch milliseconds. At least 1: the wire has no zero time.
pub(crate) fn filetime_to_epoch_ms(ticks: u64) -> u64 {
    const EPOCH_DIFFERENCE_MS: u64 = 11_644_473_600_000;
    (ticks / 10_000).saturating_sub(EPOCH_DIFFERENCE_MS).max(1)
}

/// File name of an image path (either separator).
pub(crate) fn file_name_of(path: &str) -> String {
    path.rsplit(['\\', '/']).next().unwrap_or("").to_string()
}

/// The window list the model may see: visible, titled, not ours, at most `MAX_APPS_LISTED`.
pub(crate) fn listable(windows: Vec<WindowInfo>, own_process_id: u32) -> Vec<WindowInfo> {
    filter_windows(windows.into_iter().filter(|w| !w.title.trim().is_empty()).collect(), own_process_id)
}

#[cfg(windows)]
pub(crate) use engine_win::{foreground_blocks_us, WindowsEngine};

#[cfg(windows)]
mod engine_win {
    use super::super::uia::RefTable;
    use super::super::uia_win;
    use super::*;
    use ::windows::core::{BOOL, PWSTR};
    use ::windows::Win32::Foundation::{CloseHandle, FILETIME, HANDLE, HWND, LPARAM, RECT};
    use ::windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFOEXW};
    use ::windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
    use ::windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    use ::windows::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentProcessId, GetProcessTimes, OpenProcess, OpenProcessToken, QueryFullProcessImageNameW,
        PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use ::windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsWindow, IsWindowVisible};
    use super::super::input::*;
    use ::windows::Win32::UI::Accessibility::IUIAutomationElement;
    use ::windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
        MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_VIRTUALDESK, MOUSEINPUT, MOUSE_EVENT_FLAGS, VIRTUAL_KEY,
    };
    use ::windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetSystemMetrics, GetWindowRect, IsIconic, SetForegroundWindow, ShowWindow, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
        SM_YVIRTUALSCREEN, SW_RESTORE,
    };

    /// Process facts that the identity and the elevation check need.
    struct ProcessFacts {
        creation_time: u64,
        elevated: bool,
        name: String,
    }

    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }

    fn token_elevated(process: HANDLE) -> Option<bool> {
        unsafe {
            let mut token = HANDLE::default();
            OpenProcessToken(process, TOKEN_QUERY, &mut token).ok()?;
            let token = Handle(token);
            let mut elevation = TOKEN_ELEVATION::default();
            let mut returned = 0u32;
            GetTokenInformation(token.0, TokenElevation, Some(&mut elevation as *mut _ as *mut _), std::mem::size_of::<TOKEN_ELEVATION>() as u32, &mut returned).ok()?;
            Some(elevation.TokenIsElevated != 0)
        }
    }

    fn process_facts(pid: u32) -> Option<ProcessFacts> {
        unsafe {
            let process = Handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?);
            let (mut created, mut exited, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
            GetProcessTimes(process.0, &mut created, &mut exited, &mut kernel, &mut user).ok()?;
            let ticks = ((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64;
            let mut buffer = [0u16; 1024];
            let mut size = buffer.len() as u32;
            let name = match QueryFullProcessImageNameW(process.0, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut size) {
                Ok(()) => file_name_of(&String::from_utf16_lossy(&buffer[..size as usize])),
                Err(_) => String::new(),
            };
            Some(ProcessFacts { creation_time: filetime_to_epoch_ms(ticks), elevated: elevated_from_probe(token_elevated(process.0)), name })
        }
    }

    fn own_elevated() -> bool {
        unsafe { token_elevated(GetCurrentProcess()).unwrap_or(false) }
    }

    fn window_title(hwnd: HWND) -> String {
        let mut buffer = [0u16; 512];
        let len = unsafe { GetWindowTextW(hwnd, &mut buffer) };
        String::from_utf16_lossy(&buffer[..len.max(0) as usize])
    }

    fn window_pid(hwnd: HWND) -> u32 {
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        pid
    }

    const MONITORINFOF_PRIMARY: u32 = 1;

    unsafe extern "system" fn collect_monitor(hmonitor: HMONITOR, _hdc: HDC, _rect: *mut RECT, lparam: LPARAM) -> BOOL {
        let displays = &mut *(lparam.0 as *mut Vec<DisplayInfo>);
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(hmonitor, &mut info.monitorInfo as *mut _ as *mut _).as_bool() {
            let r = info.monitorInfo.rcMonitor;
            let len = info.szDevice.iter().position(|&c| c == 0).unwrap_or(info.szDevice.len());
            let device = String::from_utf16_lossy(&info.szDevice[..len]);
            let fallback = (displays.len() + 1) as u32;
            displays.push(DisplayInfo {
                display_id: display_number_from_device(&device, fallback),
                index: fallback,
                x: r.left,
                y: r.top,
                width: (r.right - r.left).max(0) as u32,
                height: (r.bottom - r.top).max(0) as u32,
                is_primary: (info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY) != 0,
            });
        }
        BOOL(1)
    }

    fn enumerate_displays() -> Vec<DisplayInfo> {
        let mut displays: Vec<DisplayInfo> = Vec::new();
        unsafe {
            let _ = EnumDisplayMonitors(None, None, Some(collect_monitor), LPARAM(&mut displays as *mut _ as isize));
        }
        sort_displays(displays)
    }

    /// The facts of one window, or None when its process cannot be read.
    fn probe(hwnd: HWND, own_elevated: bool, displays: &[DisplayInfo]) -> Option<WindowInfo> {
        let pid = window_pid(hwnd);
        let facts = process_facts(pid)?;
        let display_id = window_rect(hwnd).and_then(|r| display_for_rect(r.left, r.top, r.right, r.bottom, displays));
        Some(WindowInfo {
            identity: WindowIdentity { window_id: format_window_id(hwnd.0 as isize), process_id: pid, process_creation_time: facts.creation_time },
            title: window_title(hwnd),
            process_name: facts.name,
            visible: unsafe { IsWindowVisible(hwnd) }.as_bool(),
            elevated: blocks_as_elevated(facts.elevated, own_elevated),
            display_id,
        })
    }

    /// True when the foreground window belongs to an elevated process and we are not elevated (the same check as `probe`).
    /// No foreground window (a secure desktop) or an unreadable process is not reported here.
    pub(crate) fn foreground_blocks_us() -> bool {
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd.0.is_null() {
            return false;
        }
        process_facts(window_pid(hwnd)).is_some_and(|facts| blocks_as_elevated(facts.elevated, own_elevated()))
    }

    unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let handles = &mut *(lparam.0 as *mut Vec<isize>);
        handles.push(hwnd.0 as isize);
        BOOL(1)
    }

    fn top_level_windows() -> Vec<isize> {
        let mut handles: Vec<isize> = Vec::new();
        unsafe {
            let _ = EnumWindows(Some(collect), LPARAM(&mut handles as *mut _ as isize));
        }
        handles
    }

    /// Time the OS gets to move the foreground after `SetForegroundWindow`.
    const FOREGROUND_SETTLE_MS: u64 = 50;

    /// One `SendInput` call with one event. Every event carries `OWN_INPUT_TAG`. True when the OS took it.
    fn send(input: INPUT) -> bool {
        unsafe { SendInput(&[input], std::mem::size_of::<INPUT>() as i32) == 1 }
    }

    fn key_event(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
        INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: OWN_INPUT_TAG } } }
    }

    fn mouse_event(dx: i32, dy: i32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
        INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: 0, dwFlags: flags, time: 0, dwExtraInfo: OWN_INPUT_TAG } } }
    }

    fn sent(ok: bool) -> StepResult {
        if ok {
            StepResult::Done
        } else {
            StepResult::Failed
        }
    }

    fn virtual_desktop() -> Rect {
        unsafe {
            let (x, y) = (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN));
            Rect { left: x, top: y, right: x + GetSystemMetrics(SM_CXVIRTUALSCREEN), bottom: y + GetSystemMetrics(SM_CYVIRTUALSCREEN) }
        }
    }

    fn window_rect(hwnd: HWND) -> Option<Rect> {
        let mut rect = RECT::default();
        unsafe { GetWindowRect(hwnd, &mut rect) }.ok()?;
        Some(Rect { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom })
    }

    fn foreground_now(target: HWND) -> ForegroundState {
        let foreground = unsafe { GetForegroundWindow() };
        let foreground_pid = if foreground.0.is_null() { 0 } else { window_pid(foreground) };
        foreground_state(foreground.0 as isize, target.0 as isize, foreground_pid, window_pid(target))
    }

    /// Bring the granted window to the front only when it is not there. Input never goes out before this says `Done`.
    fn ensure_foreground(target: HWND) -> StepResult {
        match foreground_now(target) {
            ForegroundState::Ready => StepResult::Done,
            ForegroundState::Secure => StepResult::Refuse(EngineError::SecureInput),
            ForegroundState::Bring => {
                unsafe {
                    if IsIconic(target).as_bool() {
                        let _ = ShowWindow(target, SW_RESTORE);
                    }
                    let _ = SetForegroundWindow(target);
                }
                std::thread::sleep(std::time::Duration::from_millis(FOREGROUND_SETTLE_MS));
                match foreground_now(target) {
                    ForegroundState::Ready => StepResult::Done,
                    ForegroundState::Secure => StepResult::Refuse(EngineError::SecureInput),
                    ForegroundState::Bring => StepResult::NotSupported,
                }
            }
        }
    }

    fn move_pointer(x: i32, y: i32) -> StepResult {
        let (nx, ny) = normalize_absolute(x, y, virtual_desktop());
        sent(send(mouse_event(nx, ny, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK)))
    }

    /// The real engine: reads windows and their UI Automation tree. It lives on one thread (COM apartment).
    pub(crate) struct WindowsEngine {
        automation: uia_win::Automation,
        own_process_id: u32,
        own_elevated: bool,
        attached: Option<(WindowIdentity, isize)>,
        refs: RefTable,
        held: HeldInput,
        watch: super::super::takeover::InputWatch,
    }

    impl WindowsEngine {
        /// Initialise COM on the calling thread and create the automation client. Call it on the engine thread.
        pub(crate) fn new() -> EngineResult<Self> {
            unsafe {
                // S_FALSE (already initialised) is fine; a changed-mode error means COM is up with another model, also fine for UIA.
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            }
            let automation = uia_win::Automation::new().map_err(|_| EngineError::NativeUnavailable)?;
            Ok(WindowsEngine { automation, own_process_id: unsafe { GetCurrentProcessId() }, own_elevated: own_elevated(), attached: None, refs: RefTable::default(), held: HeldInput::default(), watch: Default::default() })
        }

        fn live_window(&self, identity: &WindowIdentity) -> EngineResult<(WindowInfo, isize)> {
            let handle = parse_window_id(&identity.window_id).ok_or(EngineError::StaleTarget)?;
            let hwnd = HWND(handle as *mut _);
            if !unsafe { IsWindow(Some(hwnd)) }.as_bool() {
                return Err(EngineError::StaleTarget);
            }
            let live = probe(hwnd, self.own_elevated, &[]).ok_or(EngineError::StaleTarget)?;
            if !identity_matches(identity, &live.identity) {
                return Err(EngineError::StaleTarget);
            }
            check_attach(identity, &live)?;
            Ok((live, handle))
        }

        /// The live element of a ref of the latest snapshot. A foreign or older ref is `StaleElement`.
        fn element(&self, element_ref: &str) -> EngineResult<IUIAutomationElement> {
            let (_, handle) = self.attached.as_ref().ok_or(EngineError::StaleTarget)?;
            let id = self.refs.resolve(element_ref)?;
            self.automation.find(HWND(*handle as *mut _), id).ok_or(EngineError::StaleElement)
        }

        /// The window must still be the granted one and not elevated before any input; returns its handle.
        fn drive_window(&self) -> EngineResult<HWND> {
            let (identity, _) = self.attached.clone().ok_or(EngineError::StaleTarget)?;
            let (_, handle) = self.live_window(&identity)?;
            Ok(HWND(handle as *mut _))
        }

        /// Perform one step. Thin: the decision of which step and what follows is `run_plan`'s.
        fn exec(&self, step: &Step) -> StepResult {
            let hwnd = self.attached.as_ref().map(|(_, handle)| HWND(*handle as *mut _));
            let on_element = |element_ref: &str, act: &dyn Fn(&IUIAutomationElement) -> StepResult| match self.element(element_ref) {
                Ok(element) => act(&element),
                Err(error) => StepResult::Refuse(error),
            };
            match step {
                Step::UiaInvoke { element_ref } => on_element(element_ref, &uia_win::invoke),
                Step::UiaSetValue { element_ref, text } => on_element(element_ref, &|e| uia_win::set_value(e, &text.0)),
                Step::UiaFocus { element_ref } => on_element(element_ref, &uia_win::focus),
                Step::Foreground => hwnd.map_or(StepResult::Failed, ensure_foreground),
                Step::MoveToElement { element_ref } => {
                    let Some(window) = hwnd.and_then(window_rect) else { return StepResult::Failed };
                    on_element(element_ref, &|e| match pointer_target(uia_win::facts(e).1, window) {
                        Some((x, y)) => move_pointer(x, y),
                        None => StepResult::NotSupported,
                    })
                }
                Step::KeyDown(k) => sent(send(key_event(k.vk, 0, if k.extended { KEYEVENTF_EXTENDEDKEY } else { KEYBD_EVENT_FLAGS(0) }))),
                Step::KeyUp(k) => sent(send(key_event(k.vk, 0, KEYEVENTF_KEYUP | if k.extended { KEYEVENTF_EXTENDEDKEY } else { KEYBD_EVENT_FLAGS(0) }))),
                Step::UnicodeDown(unit) => sent(send(key_event(0, *unit, KEYEVENTF_UNICODE))),
                Step::UnicodeUp(unit) => sent(send(key_event(0, *unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP))),
                Step::MouseDown(Button::Left) => sent(send(mouse_event(0, 0, MOUSEEVENTF_LEFTDOWN))),
                Step::MouseUp(Button::Left) => sent(send(mouse_event(0, 0, MOUSEEVENTF_LEFTUP))),
                Step::Pause(ms) => {
                    std::thread::sleep(std::time::Duration::from_millis(*ms));
                    StepResult::Done
                }
            }
        }

        fn run(&mut self, plan: Plan) -> EngineResult<()> {
            let mut held = std::mem::take(&mut self.held);
            let result = run_plan(&plan, &mut held, &|| false, &mut |step| self.exec(step));
            self.held = held;
            result
        }
    }

    impl ComputerEngine for WindowsEngine {
        fn capabilities(&self) -> EngineCapabilities {
            EngineCapabilities { can_observe: true, can_drive: true, can_screenshot: true, reports_elevated: true, reports_takeover: true }
        }

        fn list_windows(&self) -> EngineResult<Vec<WindowInfo>> {
            let displays = enumerate_displays();
            let all = top_level_windows().into_iter().filter_map(|h| probe(HWND(h as *mut _), self.own_elevated, &displays)).collect();
            Ok(listable(all, self.own_process_id))
        }

        fn list_displays(&self) -> EngineResult<Vec<DisplayInfo>> {
            Ok(enumerate_displays())
        }

        fn attach(&mut self, identity: &WindowIdentity) -> EngineResult<WindowInfo> {
            let (live, handle) = self.live_window(identity)?;
            self.refs.clear();
            self.attached = Some((identity.clone(), handle));
            self.watch.arm(false);
            Ok(live)
        }

        fn snapshot(&mut self) -> EngineResult<Snapshot> {
            let (identity, _) = self.attached.clone().ok_or(EngineError::StaleTarget)?;
            // The window may have closed or changed owner since the attach.
            let (_, handle) = self.live_window(&identity)?;
            let root = self.automation.read_window(HWND(handle as *mut _)).map_err(|_| EngineError::StaleTarget)?;
            let epoch = self.refs.begin();
            let (snapshot, refs) = super::super::uia::snapshot_tree(&root, epoch, MAX_SNAPSHOT_NODES, MAX_SNAPSHOT_TEXT_CHARS);
            self.refs.register(refs);
            Ok(snapshot)
        }

        fn screenshot(&mut self) -> EngineResult<Frame> {
            let (identity, _) = self.attached.clone().ok_or(EngineError::StaleTarget)?;
            // Only the granted window: it must still be that window and not elevated.
            let (_, handle) = self.live_window(&identity)?;
            super::super::capture_win::capture_window(HWND(handle as *mut _))
        }

        fn close(&mut self) -> EngineResult<()> {
            let _ = self.release_input();
            self.attached = None;
            self.refs.clear();
            Ok(())
        }

        fn click(&mut self, element_ref: &str) -> EngineResult<()> {
            self.drive_window()?;
            let (facts, _) = uia_win::facts(&self.element(element_ref)?);
            let plan = InputPlanner::default().plan_click(element_ref, &facts)?;
            self.run(plan)
        }

        fn type_text(&mut self, element_ref: &str, text: &str) -> EngineResult<()> {
            self.drive_window()?;
            let (facts, _) = uia_win::facts(&self.element(element_ref)?);
            let plan = InputPlanner::default().plan_type(element_ref, text, &facts)?;
            self.run(plan)
        }

        fn press_key(&mut self, key: &str) -> EngineResult<()> {
            self.drive_window()?;
            let plan = InputPlanner::default().plan_key(key)?;
            self.run(plan)
        }

        fn release_input(&mut self) -> EngineResult<()> {
            for step in self.held.release_all() {
                let _ = self.exec(&step);
            }
            // The hooks exist only while a window is attached: reset, close and drop all end here.
            self.watch.disarm();
            Ok(())
        }

        fn resume_takeover(&mut self) {
            self.watch.resume();
        }

        fn set_takeover_detection(&mut self, enabled: bool) {
            self.watch.arm(enabled);
        }
    }

    impl Drop for WindowsEngine {
        /// Nothing stays pressed when the engine goes away.
        fn drop(&mut self) {
            let _ = self.release_input();
        }
    }

    /// Manual proof (needs a desktop session): list the real windows and snapshot the first one that is not elevated.
    /// Run with `cargo test real_window_snapshot -- --ignored --nocapture`.
    #[cfg(test)]
    mod real {
        use super::*;

        #[test]
        #[ignore]
        fn real_window_snapshot() {
            let mut engine = WindowsEngine::new().expect("engine");
            let windows = engine.list_windows().expect("list");
            let target = windows.iter().find(|w| !w.elevated).expect("a non-elevated window");
            engine.attach(&target.identity).expect("attach");
            let snapshot = engine.snapshot().expect("snapshot");
            println!("{} -> {} nodes, truncated {}", target.title, snapshot.nodes.len(), snapshot.truncated);
            assert!(!snapshot.nodes.is_empty());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(window: &str, pid: u32, created: u64) -> WindowIdentity {
        WindowIdentity { window_id: window.into(), process_id: pid, process_creation_time: created }
    }
    fn info(title: &str, pid: u32, visible: bool) -> WindowInfo {
        WindowInfo { identity: id(title, pid, 1), title: title.into(), process_name: String::new(), visible, elevated: false, display_id: None }
    }

    #[test]
    fn window_ids_round_trip() {
        for hwnd in [0x1a2b_isize, 1, 0x7fff_ffff] {
            assert_eq!(parse_window_id(&format_window_id(hwnd)), Some(hwnd));
        }
        assert_eq!(format_window_id(0x1a2b), "w1a2b");
    }

    #[test]
    fn bad_window_ids_do_not_parse() {
        for bad in ["", "w", "1a2b", "wxyz", "w11111111111111111", "e1"] {
            assert_eq!(parse_window_id(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_reused_pid_with_another_creation_time_is_stale() {
        let granted = id("w1", 4, 100);
        let table = [
            (id("w1", 4, 100), true, false),
            (id("w1", 4, 200), false, true),
            (id("w1", 5, 100), false, false),
            (id("w2", 4, 100), false, false),
        ];
        for (live, matches, reused) in table {
            assert_eq!(identity_matches(&granted, &live), matches);
            assert_eq!(is_reused_pid(&granted, &live), reused);
        }
    }

    #[test]
    fn elevated_windows_block_only_a_non_elevated_us() {
        let table = [(true, false, true), (true, true, false), (false, false, false), (false, true, false)];
        for (window, own, want) in table {
            assert_eq!(blocks_as_elevated(window, own), want);
        }
    }

    #[test]
    fn an_unreadable_token_counts_as_elevated() {
        let table = [(None, true), (Some(true), true), (Some(false), false)];
        for (probe, want) in table {
            assert_eq!(elevated_from_probe(probe), want);
        }
    }

    #[test]
    fn attach_refuses_an_elevated_window_through_the_shared_check() {
        let granted = id("w1", 4, 100);
        let mut live = info("w1", 4, true);
        live.identity = granted.clone();
        live.elevated = blocks_as_elevated(true, false);
        assert_eq!(check_attach(&granted, &live), Err(EngineError::ElevatedWindow));
    }

    #[test]
    fn filetime_converts_to_epoch_milliseconds() {
        // 2020-01-01T00:00:00Z is 1577836800000 ms since 1970 and 132223104000000000 ticks since 1601.
        assert_eq!(filetime_to_epoch_ms(132_223_104_000_000_000), 1_577_836_800_000);
        assert_eq!(filetime_to_epoch_ms(0), 1);
    }

    #[test]
    fn file_names_drop_the_directory() {
        let table = [("C:\\Windows\\notepad.exe", "notepad.exe"), ("a/b.exe", "b.exe"), ("x.exe", "x.exe"), ("", "")];
        for (path, want) in table {
            assert_eq!(file_name_of(path), want);
        }
    }

    #[test]
    fn the_list_drops_untitled_invisible_and_own_windows() {
        let list = vec![info("Notepad", 1, true), info("  ", 2, true), info("Hidden", 3, false), info("Own", 9, true)];
        let kept: Vec<String> = listable(list, 9).into_iter().map(|w| w.title).collect();
        assert_eq!(kept, ["Notepad"]);
    }
}
