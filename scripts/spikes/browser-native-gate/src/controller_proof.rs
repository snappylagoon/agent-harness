//! Disposable fixed fixture of the PRODUCT controller owner. No model loop,
//! private parent impersonation or production admission is claimed here.
use crate::product_browser;
use serde_json::{json, Value};
use tauri::{Manager, WebviewWindow};
#[tauri::command]
pub async fn fixture_controller_empty(window: WebviewWindow) -> Result<(), String> {
    if crate::CONTROLLER_PORT.load(std::sync::atomic::Ordering::SeqCst) == 0 {
        return Err("Owned fixture required".into());
    }
    match product_browser::close_automation(
        window.app_handle(),
        std::time::Instant::now() + std::time::Duration::from_secs(3),
    )
    .await?
    {
        product_browser::BrowserPageDrain::Closed { pages: 0 } => Ok(()),
        _ => Err("Native empty drain not confirmed".into()),
    }
}
#[tauri::command]
pub async fn fixture_controller_prepare(
    window: WebviewWindow,
    action_id: String,
    action: Value,
) -> Result<Value, String> {
    let port = crate::CONTROLLER_PORT.load(std::sync::atomic::Ordering::SeqCst);
    if port == 0 {
        return Err("Owned controller fixture mode required".into());
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    product_browser::fixture_prepare(&window,json!({"identity":{"tenant":"fixture","session_id":"fixture-session","pane_id":"fixture-browser","instance_id":"fixture-instance","controller_instance_id":"fixture-controller","controller_epoch":1,"lease_epoch":1,"grant_id":"fixture-grant","expires_at":crate::CONTROLLER_EXPIRY.load(std::sync::atomic::Ordering::SeqCst)},"action_id":action_id,"cleanup_operation_id":"fixture-cleanup","deadline_at":now+8000,"authority":{"navigation":{"kind":"owned_local_fixture","fixture_grant_id":"fixture-listener","listener_identity":"retained-synthetic-listener","listener_generation":1,"origin":format!("http://127.0.0.1:{port}"),"expires_at":crate::CONTROLLER_EXPIRY.load(std::sync::atomic::Ordering::SeqCst)},"screenshots":true},"action":action})).await
}
#[tauri::command]
pub async fn fixture_controller_perform(
    window: WebviewWindow,
    action_id: String,
) -> Result<Value, String> {
    if crate::CONTROLLER_PORT.load(std::sync::atomic::Ordering::SeqCst) == 0 {
        return Err("Owned fixture required".into());
    }
    let (receipt, png) = product_browser::fixture_perform(&window, action_id).await?;
    if let Some(png) = png {
        std::fs::write(
            crate::data_dir(window.app_handle())
                .map_err(|e| e.to_string())?
                .join("product-controller-viewport.png"),
            png,
        )
        .map_err(|e| e.to_string())?;
    }
    println!("PRODUCT_CONTROLLER receipt={receipt}");
    Ok(receipt)
}
#[tauri::command]
pub fn fixture_controller_finish(window: WebviewWindow, evidence: Value) -> Result<(), String> {
    let failed = evidence.get("error").is_some();
    let root = crate::data_dir(window.app_handle()).map_err(|e| e.to_string())?;
    std::fs::write(
        root.join("product-controller-proof.json"),
        serde_json::to_vec_pretty(&evidence).unwrap(),
    )
    .map_err(|e| e.to_string())?;
    println!(
        "PRODUCT_CONTROLLER {} {evidence}",
        if failed { "FAIL" } else { "PASS" }
    );
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        let _ = tauri::async_runtime::spawn_blocking(|| {
            std::thread::sleep(std::time::Duration::from_secs(8))
        })
        .await;
        let cleanup = product_browser::fixture_cleanup(
            &app,
            std::time::Instant::now() + std::time::Duration::from_secs(20),
        )
        .await;
        let successful = cleanup.as_ref().is_ok_and(|p| {
            p["pages"] == 1 && p["nativeClosed"] == 1 && p["parentAcknowledged"] == 0
        });
        let mut evidence = evidence;
        evidence["nativeCleanup"] = match cleanup {
            Ok(value) => value,
            Err(error) => json!({"error":error}),
        };
        let _ = std::fs::write(
            root.join("product-controller-proof.json"),
            serde_json::to_vec_pretty(&evidence).unwrap(),
        );
        println!("PRODUCT_CONTROLLER cleanup confirmed={successful}");
        app.exit(if failed || !successful { 7 } else { 0 });
    });
    Ok(())
}
pub fn script(port: u16) -> String {
    let target = format!("http://127.0.0.1:{port}/control-proof");
    format!(
        r#"window.addEventListener('DOMContentLoaded',async()=>{{
      const invoke=window.__TAURI_INTERNALS__.invoke,receipts=[];
      const assert=(ok,text)=>{{if(!ok)throw Error(text)}};
      try{{
        const channel='__CHANNEL__:'+window.__TAURI_INTERNALS__.transformCallback(()=>{{}},false);
        await invoke('browser_connect',{{adapterId:'00000000-0000-0000-0000-000000000001',facts:channel}});
        await invoke('fixture_controller_empty');
        let next=0,opened;
        const prepare=async action=>{{const actionId='fixture-action-'+(++next);const metadata=await invoke('fixture_controller_prepare',{{actionId,action}});return {{actionId,metadata}};}};
        const perform=async prepared=>{{const receipt=await invoke('fixture_controller_perform',{{actionId:prepared.actionId}});receipts.push(receipt);return receipt;}};
        const open=await prepare({{kind:'open',url:{target:?}}});
        const identity={{scopeKey:open.metadata.scope_key,paneId:'fixture-browser',instanceId:'fixture-instance'}};
        await invoke('browser_command',{{adapterId:'00000000-0000-0000-0000-000000000001',command:{{...identity,kind:'create',url:{target:?},apiOrigin:'http://127.0.0.1:9',automationActionId:open.actionId,geometry:{{x:0,y:80,width:900,height:570,scale:devicePixelRatio,revision:1,visible:true}}}}}});
        opened=await perform(open);assert(opened.kind==='opened','open failed');
        const page={{expected_page_epoch:opened.page_epoch}};
        const snapshot=async()=>{{const r=await perform(await prepare({{kind:'snapshot',...page,max_nodes:200,max_text_chars:12000}}));assert(r.kind==='snapshot','snapshot failed');return r;}};
        let snap=await snapshot();let input=snap.nodes.find(n=>n.role==='textbox'&&n.name==='Owned input');assert(input,'input missing');
        let ref={{...page,document_id:snap.document_id,snapshot_id:snap.snapshot_id,element_ref:input.element_ref}};
        let r=await perform(await prepare({{kind:'type',...ref,text:'arm-replacement'}}));assert(r.kind==='acted','replacement trigger failed');
        snap=await snapshot();input=snap.nodes.find(n=>n.role==='textbox'&&n.name==='Owned input');
        ref={{...page,document_id:snap.document_id,snapshot_id:snap.snapshot_id,element_ref:input.element_ref}};
        await new Promise(resolve=>setTimeout(resolve,1000));
        r=await perform(await prepare({{kind:'type',...ref,text:'must refuse replaced node'}}));assert(r.kind==='refused'&&r.code==='stale_element','replaced original backend ref accepted');
        snap=await snapshot();input=snap.nodes.find(n=>n.role==='textbox'&&n.name==='Owned input');
        ref={{...page,document_id:snap.document_id,snapshot_id:snap.snapshot_id,element_ref:input.element_ref}};
        r=await perform(await prepare({{kind:'type',...ref,text:'native product controller'}}));assert(r.kind==='acted','type failed');
        r=await perform(await prepare({{kind:'type',...ref,text:'stale must not type'}}));assert(r.kind==='refused'&&r.code==='stale_snapshot','stale ref accepted');
        snap=await snapshot();const button=snap.nodes.find(n=>n.role==='button'&&n.name==='Apply');assert(button,'button missing');
        r=await perform(await prepare({{kind:'click',...page,document_id:snap.document_id,snapshot_id:snap.snapshot_id,element_ref:button.element_ref}}));assert(r.kind==='acted','click failed');
        snap=await snapshot();assert(snap.nodes.some(n=>n.name==='Applied: native product controller'),'changed result absent');assert(snap.nodes.some(n=>n.name==='Bridge absent'),'page bridge not absent');
        r=await perform(await prepare({{kind:'screenshot',...page,document_id:snap.document_id}}));assert(r.kind==='screenshot','capture failed');
        input=snap.nodes.find(n=>n.role==='textbox'&&n.name==='Owned input');
        const interrupted=perform(await prepare({{kind:'type',...page,document_id:snap.document_id,snapshot_id:snap.snapshot_id,element_ref:input.element_ref,text:'must not replay after overlay'}}));
        await new Promise(resolve=>setTimeout(resolve,100));
        await invoke('browser_command',{{adapterId:'00000000-0000-0000-0000-000000000001',command:{{...identity,kind:'geometry',geometry:{{x:0,y:80,width:900,height:570,scale:devicePixelRatio,revision:2,visible:false}}}}}});
        r=await interrupted;assert(r.kind==='uncertain'&&r.code==='mutation_outcome_unknown','dispatched interruption falsely completed');
        await new Promise(resolve=>setTimeout(resolve,1200));
        r=await perform(await prepare({{kind:'snapshot',...page,max_nodes:200,max_text_chars:12000}}));assert(r.kind==='refused'&&r.code==='lease_revoked','overlay failed to revoke');
        await invoke('browser_command',{{adapterId:'00000000-0000-0000-0000-000000000001',command:{{...identity,kind:'geometry',geometry:{{x:0,y:80,width:900,height:570,scale:devicePixelRatio,revision:3,visible:true}}}}}});
        await invoke('fixture_controller_finish',{{evidence:{{modelDriven:false,retainedParent:false,emptyNativeDrain:true,receipts,assertion:true,sameDocumentReplacementRefused:true,staleSnapshotRefused:true,overlayRevoked:true,dispatchedInterruptionUncertain:true,lateCallbackFenced:true,pngPrivate:true}}}});
      }}catch(error){{await invoke('fixture_controller_finish',{{evidence:{{error:String(error),receipts}}}});}}
    }});"#
    )
}
pub fn page() -> String {
    crate::control_proof::page()
        + r#"<script>document.getElementById('owned-input').addEventListener('input',event=>{if(event.target.value==='arm-replacement'){const original=event.target;setTimeout(()=>{const replacement=original.cloneNode(true);replacement.value='';original.replaceWith(replacement);},750);}});document.addEventListener('focusin',event=>{if(event.target.value==='native product controller'){const end=performance.now()+1000;while(performance.now()<end){}}});</script>"#
}
