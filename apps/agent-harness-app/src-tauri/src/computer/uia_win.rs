//! The thin UI Automation layer: it reads one window into the plain `UiaNode` tree and decides nothing.
//! A password element is not read beyond its flag; its value and children are never requested.
use super::input::{ElementFacts, Rect, StepResult};
use super::uia::*;
use ::windows::core::{Interface, BSTR};
use ::windows::Win32::Foundation::HWND;
use ::windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use ::windows::Win32::System::Ole::{SafeArrayDestroy, SafeArrayGetElement, SafeArrayGetLBound, SafeArrayGetUBound};
use ::windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationInvokePattern, IUIAutomationSelectionItemPattern, IUIAutomationTogglePattern,
    IUIAutomationTreeWalker, IUIAutomationValuePattern, UIA_InvokePatternId, UIA_SelectionItemPatternId, UIA_TogglePatternId, UIA_ValuePatternId,
};

pub(crate) struct Automation {
    automation: IUIAutomation,
    walker: IUIAutomationTreeWalker,
}

impl Automation {
    pub(crate) fn new() -> ::windows::core::Result<Self> {
        let automation: IUIAutomation = unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)? };
        let walker = unsafe { automation.ControlViewWalker()? };
        Ok(Automation { automation, walker })
    }

    /// Read the control view of one top-level window, bounded by `MAX_WALK_NODES` and `MAX_WALK_DEPTH`.
    pub(crate) fn read_window(&self, hwnd: HWND) -> ::windows::core::Result<UiaNode> {
        let root = unsafe { self.automation.ElementFromHandle(hwnd)? };
        let mut budget = MAX_WALK_NODES;
        Ok(self.read(&root, 0, &mut budget))
    }

    fn read(&self, element: &IUIAutomationElement, depth: usize, budget: &mut usize) -> UiaNode {
        *budget = budget.saturating_sub(1);
        let control_type = unsafe { element.CurrentControlType() }.map(|t| t.0).unwrap_or(0);
        let role = role_from_control_type(control_type);
        let is_password = unsafe { element.CurrentIsPassword() }.map(|b| b.as_bool()).unwrap_or(true);
        let offscreen = unsafe { element.CurrentIsOffscreen() }.map(|b| b.as_bool()).unwrap_or(false);
        let mut node = UiaNode {
            runtime_id: runtime_id(element),
            role: role.to_string(),
            name: String::new(),
            value: None,
            is_password,
            offscreen,
            kind: kind_from_control_type(control_type, depth),
            children: Vec::new(),
        };
        if is_password || offscreen {
            return node;
        }
        node.name = unsafe { element.CurrentName() }.map(|n| n.to_string()).unwrap_or_default();
        if reads_value(role) {
            node.value = value_of(element);
        }
        if depth < MAX_WALK_DEPTH {
            let mut child = unsafe { self.walker.GetFirstChildElement(element) }.ok();
            while let Some(current) = child {
                if *budget == 0 {
                    break;
                }
                node.children.push(self.read(&current, depth + 1, budget));
                child = unsafe { self.walker.GetNextSiblingElement(&current) }.ok();
            }
        }
        node
    }
}

fn value_of(element: &IUIAutomationElement) -> Option<String> {
    let pattern = unsafe { element.GetCurrentPattern(UIA_ValuePatternId) }.ok()?;
    let value: IUIAutomationValuePattern = pattern.cast().ok()?;
    unsafe { value.CurrentValue() }.ok().map(|v| v.to_string())
}

fn runtime_id(element: &IUIAutomationElement) -> RuntimeId {
    let mut ids = Vec::new();
    unsafe {
        let Ok(array) = element.GetRuntimeId() else { return ids };
        if array.is_null() {
            return ids;
        }
        if let (Ok(low), Ok(high)) = (SafeArrayGetLBound(array, 1), SafeArrayGetUBound(array, 1)) {
            for index in low..=high {
                let mut part = 0i32;
                if SafeArrayGetElement(array, &index, &mut part as *mut i32 as *mut _).is_ok() {
                    ids.push(part);
                }
            }
        }
        let _ = SafeArrayDestroy(array);
    }
    ids
}

// Acting on elements: patterns only; every decision (which step, what next) is in `input.rs`.

impl Automation {
    /// The live element behind a runtime id of the latest snapshot, searched in the window under the same bounds as the read.
    pub(crate) fn find(&self, hwnd: HWND, id: &RuntimeId) -> Option<IUIAutomationElement> {
        let root = unsafe { self.automation.ElementFromHandle(hwnd).ok()? };
        let mut budget = MAX_WALK_NODES;
        self.search(&root, id, 0, &mut budget)
    }

    fn search(&self, element: &IUIAutomationElement, id: &RuntimeId, depth: usize, budget: &mut usize) -> Option<IUIAutomationElement> {
        if *budget == 0 {
            return None;
        }
        *budget -= 1;
        if runtime_id(element) == *id {
            return Some(element.clone());
        }
        if depth >= MAX_WALK_DEPTH {
            return None;
        }
        let mut child = unsafe { self.walker.GetFirstChildElement(element) }.ok();
        while let Some(current) = child {
            if let Some(found) = self.search(&current, id, depth + 1, budget) {
                return Some(found);
            }
            child = unsafe { self.walker.GetNextSiblingElement(&current) }.ok();
        }
        None
    }
}

/// What the planner needs of a live element, and its bounding rectangle. An unreadable password flag counts as a password.
pub(crate) fn facts(element: &IUIAutomationElement) -> (ElementFacts, Option<Rect>) {
    let is_password = unsafe { element.CurrentIsPassword() }.map(|b| b.as_bool()).unwrap_or(true);
    let enabled = unsafe { element.CurrentIsEnabled() }.map(|b| b.as_bool()).unwrap_or(false);
    let offscreen = unsafe { element.CurrentIsOffscreen() }.map(|b| b.as_bool()).unwrap_or(false);
    let value_settable_empty = !is_password && value_pattern(element).is_some_and(|p| {
        let writable = unsafe { p.CurrentIsReadOnly() }.map(|b| !b.as_bool()).unwrap_or(false);
        writable && unsafe { p.CurrentValue() }.map(|v| v.is_empty()).unwrap_or(false)
    });
    let rect = unsafe { element.CurrentBoundingRectangle() }.ok().map(|r| Rect { left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    (ElementFacts { is_password, enabled, offscreen, value_settable_empty }, rect)
}

fn value_pattern(element: &IUIAutomationElement) -> Option<IUIAutomationValuePattern> {
    unsafe { element.GetCurrentPattern(UIA_ValuePatternId) }.ok()?.cast().ok()
}

/// Invoke, else toggle, else select. A missing pattern is `NotSupported` (nothing happened); a failing one is `Failed`.
pub(crate) fn invoke(element: &IUIAutomationElement) -> StepResult {
    if let Some(pattern) = unsafe { element.GetCurrentPattern(UIA_InvokePatternId) }.ok().and_then(|p| p.cast::<IUIAutomationInvokePattern>().ok()) {
        return done_or_failed(unsafe { pattern.Invoke() });
    }
    if let Some(pattern) = unsafe { element.GetCurrentPattern(UIA_TogglePatternId) }.ok().and_then(|p| p.cast::<IUIAutomationTogglePattern>().ok()) {
        return done_or_failed(unsafe { pattern.Toggle() });
    }
    if let Some(pattern) = unsafe { element.GetCurrentPattern(UIA_SelectionItemPatternId) }.ok().and_then(|p| p.cast::<IUIAutomationSelectionItemPattern>().ok()) {
        return done_or_failed(unsafe { pattern.Select() });
    }
    StepResult::NotSupported
}

pub(crate) fn set_value(element: &IUIAutomationElement, text: &str) -> StepResult {
    match value_pattern(element) {
        Some(pattern) => done_or_failed(unsafe { pattern.SetValue(&BSTR::from(text)) }),
        None => StepResult::NotSupported,
    }
}

pub(crate) fn focus(element: &IUIAutomationElement) -> StepResult {
    done_or_failed(unsafe { element.SetFocus() })
}

fn done_or_failed(result: ::windows::core::Result<()>) -> StepResult {
    if result.is_ok() {
        StepResult::Done
    } else {
        StepResult::Failed
    }
}
