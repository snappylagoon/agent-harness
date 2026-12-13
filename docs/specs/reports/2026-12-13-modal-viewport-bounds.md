Status: Built and reviewed at 2a108ce; current main documentation integrated on modal-bounds, local merge follows coordinator build.

# Modal viewport bounds

The pasted preview's content-sized textarea could grow the popup beyond the window because the shared modal owner had no viewport height limit. Shared Dialog/AlertDialog CSS now enforces viewport gutters, a dynamic viewport height maximum, scrolling and long-content wrapping outside the utility layers. The command palette no longer overrides centered vertical positioning. Preview textarea sizing is fixed and shrinkable, preserving the header/footer; smaller-than-chrome windows retain whole-popup scrolling and action reachability.

The paste classifier now returns no success notice for generated text attachments. File staging and unsupported/limit/error notices remain unchanged. No new state machine, emitter or clipboard access was introduced. Existing preview events and acknowledged native occlusion lifecycle remain the owners.

Worker verification passed 18 paste logic tests, four modal DOM/lifecycle tests, six BrowserSurface tests, three existing composer scenarios, app/test types and 45 guards. Actual browser rendering passed 64 cases across four viewports, two themes, default/overridden spacing/radius/chrome tokens and four modal types. At 640×240 the popup measured x16/y16/w608/h208, with header/actions visible. Resize-in-place retained the same textarea node and all 108,000 characters. Initial fixture setup/typecheck issues were corrected; no step went stale.

Coordinator review inspected CSS precedence, preview flex scrolling, success notice producer and unchanged native hide/lease ownership. Main was merged into the implementation branch without conflicts; its additional changes were self-edit research documents only. The coordinator additionally runs the production build and docs/diff checks before local main integration. Worker logs, geometry JSON and screenshots are retained in the implementation worktree's ignored `.tmp/modal-bounds-report.md` and adjacent artifacts.

No full UI suite or native desktop rendering is claimed for this milestone. Real native modal/Browser interaction is a later combined activation check with the separately owned corner clipping fix. No main restart, user clipboard/data access or push was performed during modal verification.
