//! The thin UI Automation layer: it reads one window into the plain `UiaNode` tree and decides nothing.
//! A password element is not read beyond its flag; its value and children are never requested.
use super::uia::*;
use ::windows::core::Interface;
use ::windows::Win32::Foundation::HWND;
use ::windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use ::windows::Win32::System::Ole::{SafeArrayDestroy, SafeArrayGetElement, SafeArrayGetLBound, SafeArrayGetUBound};
use ::windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTreeWalker, IUIAutomationValuePattern, UIA_ValuePatternId,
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
