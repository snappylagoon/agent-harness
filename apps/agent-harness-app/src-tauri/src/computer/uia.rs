//! The accessibility tree as plain data, and the pure rules that turn it into a bounded snapshot.
//! The OS calls that fill the tree live in `uia_win.rs`; they convert and decide nothing.
#![allow(dead_code)]
use super::engine::*;
use std::collections::HashMap;

/// UIA runtime id of one element: stable while the element lives.
pub(crate) type RuntimeId = Vec<i32>;

/// Hard cap on the elements the OS layer reads for one snapshot, before any rule runs.
pub(crate) const MAX_WALK_NODES: usize = 4000;
/// Hard cap on the depth the OS layer descends.
pub(crate) const MAX_WALK_DEPTH: usize = 48;

/// What layer an element opens. An open menu or dialog is listed before the rest of the window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(serde::Deserialize))]
#[cfg_attr(test, serde(rename_all = "lowercase"))]
pub(crate) enum NodeKind {
    Menu,
    Dialog,
    Window,
    Other,
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(test, derive(serde::Deserialize))]
pub(crate) struct UiaNode {
    #[cfg_attr(test, serde(default))]
    pub runtime_id: RuntimeId,
    pub role: String,
    #[cfg_attr(test, serde(default))]
    pub name: String,
    #[cfg_attr(test, serde(default))]
    pub value: Option<String>,
    #[cfg_attr(test, serde(default))]
    pub is_password: bool,
    #[cfg_attr(test, serde(default))]
    pub offscreen: bool,
    #[cfg_attr(test, serde(default = "other_kind"))]
    pub kind: NodeKind,
    #[cfg_attr(test, serde(default))]
    pub children: Vec<UiaNode>,
}

#[cfg(test)]
fn other_kind() -> NodeKind {
    NodeKind::Other
}

/// Short role word of a UIA control type id (`UIA_*ControlTypeId`).
pub(crate) fn role_from_control_type(id: i32) -> &'static str {
    match id {
        50000 => "button",
        50001 => "calendar",
        50002 => "checkbox",
        50003 => "combobox",
        50004 => "edit",
        50005 => "link",
        50006 => "image",
        50007 => "listitem",
        50008 => "list",
        50009 => "menu",
        50010 => "menubar",
        50011 => "menuitem",
        50012 => "progressbar",
        50013 => "radiobutton",
        50014 => "scrollbar",
        50015 => "slider",
        50016 => "spinner",
        50017 => "statusbar",
        50018 => "tab",
        50019 => "tabitem",
        50020 => "text",
        50021 => "toolbar",
        50022 => "tooltip",
        50023 => "tree",
        50024 => "treeitem",
        50026 => "group",
        50028 => "datagrid",
        50029 => "dataitem",
        50030 => "document",
        50031 => "splitbutton",
        50032 => "window",
        50033 => "pane",
        50034 => "header",
        50035 => "headeritem",
        50036 => "table",
        50037 => "titlebar",
        50038 => "separator",
        _ => "element",
    }
}

/// Layer of an element: a menu is a menu layer; a window below the root is a dialog.
pub(crate) fn kind_from_control_type(id: i32, depth: usize) -> NodeKind {
    match (id, depth) {
        (50009, _) => NodeKind::Menu,
        (50032, 0) => NodeKind::Window,
        (50032, _) => NodeKind::Dialog,
        _ => NodeKind::Other,
    }
}

/// True for the element kinds whose text value is worth reading (never a password field).
pub(crate) fn reads_value(role: &str) -> bool {
    matches!(role, "edit" | "combobox" | "document")
}

fn visit<'a>(node: &'a UiaNode, in_layer: bool, layers: &mut Vec<&'a UiaNode>, rest: &mut Vec<&'a UiaNode>) {
    // A password field is never read and an offscreen element is not on screen: both drop with their subtree.
    if node.is_password || node.offscreen {
        return;
    }
    let opens_layer = matches!(node.kind, NodeKind::Menu | NodeKind::Dialog);
    let layer = in_layer || opens_layer;
    if layer { layers.push(node) } else { rest.push(node) }
    for child in &node.children {
        visit(child, layer, layers, rest);
    }
}

/// Flatten the tree in reading order: open menus and dialogs first, then the rest of the window, each depth-first.
pub(crate) fn ordered(root: &UiaNode) -> Vec<&UiaNode> {
    let (mut layers, mut rest) = (Vec::new(), Vec::new());
    visit(root, false, &mut layers, &mut rest);
    layers.append(&mut rest);
    layers
}

fn element_ref(epoch: u64, n: usize) -> String {
    format!("e{epoch}-{n}")
}

/// Epoch of a ref `e<epoch>-<n>`, or None when the text is not a ref.
fn ref_epoch(element_ref: &str) -> Option<u64> {
    let (epoch, n) = element_ref.strip_prefix('e')?.split_once('-')?;
    n.parse::<u64>().ok()?;
    epoch.parse().ok()
}

/// Build the bounded snapshot of one tree and the refs it handed out (ref, runtime id), in snapshot order.
pub(crate) fn snapshot_tree(root: &UiaNode, epoch: u64, max_nodes: usize, max_text_chars: usize) -> (Snapshot, Vec<(String, RuntimeId)>) {
    let raw: Vec<(RawNode, &UiaNode)> = ordered(root)
        .into_iter()
        .take(max_nodes.saturating_add(1))
        .enumerate()
        .map(|(i, n)| {
            let value = if reads_value(&n.role) { n.value.clone() } else { None };
            (RawNode { element_ref: element_ref(epoch, i + 1), role: n.role.clone(), name: n.name.clone(), value, is_password: false }, n)
        })
        .collect();
    let ids: Vec<RuntimeId> = raw.iter().map(|(_, n)| n.runtime_id.clone()).collect();
    let snapshot = build_snapshot(raw.into_iter().map(|(r, _)| r).collect(), max_nodes, max_text_chars);
    let refs = snapshot.nodes.iter().map(|n| n.element_ref.clone()).zip(ids).collect();
    (snapshot, refs)
}

/// Maps the refs of the latest snapshot to runtime ids. A new snapshot starts a new epoch and forgets the old refs.
#[derive(Debug, Default)]
pub(crate) struct RefTable {
    epoch: u64,
    entries: HashMap<String, RuntimeId>,
}

impl RefTable {
    /// Start the next epoch: every older ref is stale from now on.
    pub(crate) fn begin(&mut self) -> u64 {
        self.epoch += 1;
        self.entries.clear();
        self.epoch
    }

    pub(crate) fn register(&mut self, refs: Vec<(String, RuntimeId)>) {
        self.entries.extend(refs);
    }

    pub(crate) fn clear(&mut self) {
        self.entries.clear();
    }

    /// The runtime id of a ref of the current epoch; an older, foreign or unknown ref is stale.
    pub(crate) fn resolve(&self, element_ref: &str) -> EngineResult<&RuntimeId> {
        if ref_epoch(element_ref) != Some(self.epoch) {
            return Err(EngineError::StaleElement);
        }
        self.entries.get(element_ref).ok_or(EngineError::StaleElement)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(role: &str, name: &str, kind: NodeKind, children: Vec<UiaNode>) -> UiaNode {
        UiaNode { runtime_id: vec![1, name.len() as i32], role: role.into(), name: name.into(), value: None, is_password: false, offscreen: false, kind, children }
    }
    fn leaf(name: &str) -> UiaNode {
        node("button", name, NodeKind::Other, vec![])
    }
    fn names(snapshot: &Snapshot) -> Vec<&str> {
        snapshot.nodes.iter().map(|n| n.name.as_str()).collect()
    }
    fn snap(root: &UiaNode) -> Snapshot {
        snapshot_tree(root, 1, MAX_SNAPSHOT_NODES, MAX_SNAPSHOT_TEXT_CHARS).0
    }

    #[test]
    fn roles_come_from_control_types() {
        let table = [(50000, "button"), (50004, "edit"), (50011, "menuitem"), (50032, "window"), (50025, "element"), (1, "element")];
        for (id, want) in table {
            assert_eq!(role_from_control_type(id), want);
        }
    }

    #[test]
    fn kinds_come_from_control_types_and_depth() {
        let table = [(50009, 3, NodeKind::Menu), (50032, 0, NodeKind::Window), (50032, 2, NodeKind::Dialog), (50000, 0, NodeKind::Other)];
        for (id, depth, want) in table {
            assert_eq!(kind_from_control_type(id, depth), want);
        }
    }

    #[test]
    fn names_and_values_lose_format_characters() {
        let mut edit = node("edit", "a\u{200B}b\u{202E}c", NodeKind::Other, vec![]);
        edit.value = Some("x\u{FEFF}y".into());
        let snap = snap(&node("window", "w", NodeKind::Window, vec![edit]));
        assert_eq!(snap.nodes[1].name, "abc");
        assert_eq!(snap.nodes[1].value.as_deref(), Some("xy"));
    }

    #[test]
    fn password_fields_are_dropped_with_their_value() {
        let mut pw = node("edit", "Password", NodeKind::Other, vec![leaf("inner")]);
        pw.is_password = true;
        pw.value = Some("hunter2".into());
        let snap = snap(&node("window", "w", NodeKind::Window, vec![pw, leaf("ok")]));
        assert_eq!(names(&snap), ["w", "ok"]);
        assert!(snap.nodes.iter().all(|n| n.value.is_none()));
    }

    #[test]
    fn values_are_read_for_edit_like_roles_only() {
        let mut button = leaf("b");
        button.value = Some("secret".into());
        let snap = snap(&button);
        assert_eq!(snap.nodes[0].value, None);
    }

    #[test]
    fn offscreen_elements_are_dropped_with_their_subtree() {
        let mut hidden = node("pane", "hidden", NodeKind::Other, vec![leaf("child")]);
        hidden.offscreen = true;
        assert_eq!(names(&snap(&node("window", "w", NodeKind::Window, vec![hidden, leaf("shown")]))), ["w", "shown"]);
    }

    #[test]
    fn menus_and_dialogs_come_first() {
        let menu = node("menu", "File", NodeKind::Menu, vec![leaf("New"), leaf("Open")]);
        let dialog = node("window", "Confirm", NodeKind::Dialog, vec![leaf("Yes")]);
        let root = node("window", "main", NodeKind::Window, vec![leaf("before"), menu, leaf("between"), dialog, leaf("after")]);
        assert_eq!(names(&snap(&root)), ["File", "New", "Open", "Confirm", "Yes", "main", "before", "between", "after"]);
    }

    #[test]
    fn node_limit_truncates() {
        let root = node("window", "w", NodeKind::Window, (0..10).map(|n| leaf(&format!("b{n}"))).collect());
        let (snap, refs) = snapshot_tree(&root, 1, 4, 1000);
        assert_eq!(snap.nodes.len(), 4);
        assert!(snap.truncated);
        assert_eq!(refs.len(), 4);
    }

    #[test]
    fn text_limit_truncates() {
        let root = node("window", "w", NodeKind::Window, vec![leaf("aaaa"), leaf("bbbb")]);
        let (snap, _) = snapshot_tree(&root, 1, 100, 6);
        assert_eq!(names(&snap), ["w", "aaaa"]);
        assert!(snap.truncated);
    }

    #[test]
    fn refs_carry_the_epoch_and_a_counter() {
        let (snap, refs) = snapshot_tree(&node("window", "w", NodeKind::Window, vec![leaf("a")]), 7, 10, 100);
        let got: Vec<&str> = snap.nodes.iter().map(|n| n.element_ref.as_str()).collect();
        assert_eq!(got, ["e7-1", "e7-2"]);
        assert_eq!(refs[1].0, "e7-2");
    }

    #[test]
    fn a_ref_of_an_older_epoch_is_stale() {
        let mut table = RefTable::default();
        let epoch = table.begin();
        let (_, refs) = snapshot_tree(&leaf("a"), epoch, 10, 100);
        table.register(refs);
        assert!(table.resolve("e1-1").is_ok());
        table.begin();
        assert_eq!(table.resolve("e1-1"), Err(EngineError::StaleElement));
    }

    #[test]
    fn unknown_and_malformed_refs_are_stale() {
        let mut table = RefTable::default();
        let epoch = table.begin();
        table.register(snapshot_tree(&leaf("a"), epoch, 10, 100).1);
        for bad in ["e1-9", "e2-1", "x", "e1", "e-1", "e1-x", ""] {
            assert_eq!(table.resolve(bad), Err(EngineError::StaleElement), "{bad}");
        }
    }

    #[test]
    fn fixture_tree_snapshot_is_the_golden_one() {
        let root: UiaNode = serde_json::from_str(include_str!("fixture-tree.json")).unwrap();
        let (snap, refs) = snapshot_tree(&root, 3, MAX_SNAPSHOT_NODES, MAX_SNAPSHOT_TEXT_CHARS);
        let got: Vec<(String, String, String, Option<String>)> =
            snap.nodes.iter().map(|n| (n.element_ref.clone(), n.role.clone(), n.name.clone(), n.value.clone())).collect();
        let want: Vec<(&str, &str, &str, Option<&str>)> = vec![
            ("e3-1", "menu", "File", None),
            ("e3-2", "menuitem", "New", None),
            ("e3-3", "menuitem", "Open", None),
            ("e3-4", "window", "Untitled - Notepad", None),
            ("e3-5", "menubar", "Application", None),
            ("e3-6", "menuitem", "File", None),
            ("e3-7", "edit", "Text editor", Some("hello world")),
            ("e3-8", "button", "Save", None),
        ];
        let want: Vec<_> = want.into_iter().map(|(a, b, c, d)| (a.to_string(), b.to_string(), c.to_string(), d.map(String::from))).collect();
        assert_eq!(got, want);
        assert!(!snap.truncated);
        assert_eq!(refs.len(), 8);
        assert!(!snap.nodes.iter().any(|n| n.name == "Password" || n.value.as_deref() == Some("hunter2")));
    }
}
