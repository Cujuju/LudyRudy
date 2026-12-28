use super::*;

fn loaded_directory(s: &mut Desktop, count: usize) {
    let files: Vec<_> = (0..count)
        .map(|n| json!({"name":format!("report-{n}.pdf")}))
        .collect();
    s.browser_state.remember_listing(Value::Array(files));
    s.browser_state.loaded = true;
    s.browser_state.quota_remote = "gdrive".into();
}

#[gpui::test]
fn browser_restart_restores_loaded_directory_columns_and_pixel_offset(
    cx: &mut gpui::TestAppContext,
) {
    let profile = tempfile::tempdir().unwrap();
    let file = || profile::ViewFile::new(profile.path().into());
    let location = json!({"remote":"gdrive","path":"Reports/2026"});
    const TOP: f32 = 317.5;
    {
        let (view, ref mut cx) = cx.add_window_view(Desktop::fixture);
        view.update(cx, |s, cx| {
            s.restore_views(file());
            s.browse_to("gdrive", "Reports/2026", "", cx);
            s.browser_state.dir["id"] = json!("session-only");
            s.browser_state.listing.columns =
                Some([true, true, false, true, false, true, false, false]);
            s.view["guideDismissed"] = json!(true);
            loaded_directory(s, 100);
        });
        let position = cx.update(|w, cx| {
            w.draw(cx).clear(cx);
            let browser = &view.read(cx).browser_state;
            browser.scroll.0.borrow().base_handle.bounds().center()
        });
        cx.simulate_mouse_move(position, None, Default::default());
        cx.simulate_event(gpui::ScrollEvent {
            position,
            delta: gpui::ScrollDelta::Pixels(gpui::point(px(0.), -px(TOP))),
            ..Default::default()
        });
        cx.update(|w, cx| w.draw(cx).clear(cx));
        view.update(cx, |s, cx| {
            assert_eq!(
                s.browser_state.scroll.0.borrow().base_handle.offset().y,
                -px(TOP)
            );
            s.fields.insert("filter".into(), "report-4".into());
            s.prepare_views(cx);
            assert_eq!(
                s.browser_state
                    .table_scroll()
                    .0
                    .borrow()
                    .base_handle
                    .offset()
                    .y,
                px(0.)
            );
            s.flush_views();
        });
    }
    let saved = file().load();
    assert_eq!(saved.page, "Browser");
    assert_eq!(saved.viewport.unwrap().top, TOP);
    assert_eq!(saved.columns.unwrap(), ["type", "modTime", "id"]);
    assert!(saved.guide_dismissed);
    let (view, ref mut cx) = cx.add_window_view(Desktop::fixture);
    view.update(cx, |s, _| {
        s.restore_views(file());
        s.sync_browser_session();
        s.restore_browser_location();
        assert_eq!(s.page, "Browser");
        assert_eq!(s.browser_state.dir, location);
        assert_eq!(s.browser_state.trail.len(), 2);
        assert!(s.value("filter").is_empty());
        assert_eq!(
            s.browser_state.listing.columns(),
            [true, true, false, true, false, true, false, false]
        );
        // Render the empty loading list before the first RC response.
        s.browser_state.loaded = true;
        s.browser_state.quota_remote = "gdrive".into();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    view.update(cx, |s, cx| {
        loaded_directory(s, 100);
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    view.update(cx, |s, cx| {
        assert_eq!(
            s.browser_state
                .table_scroll()
                .0
                .borrow()
                .base_handle
                .offset()
                .y,
            -px(TOP)
        );
        s.data["remoteRevision"] = json!(87);
        s.sync_browser_session();
        assert_eq!(
            s.browser_state.scroll.0.borrow().base_handle.offset().y,
            -px(TOP)
        );
        s.browse_to("gdrive", "Explicit", "report", cx);
        s.restore_browser_location();
        assert_eq!(s.browser_state.dir["path"], "Explicit");
        s.after_failed_invoke("browse");
        s.flush_views();
        assert_eq!(file().load().viewport.unwrap().path, "Reports/2026");
        s.data["daemon"]["configId"] = json!("another-config");
        s.sync_browser_session();
        s.restore_browser_location();
        assert!(s.browser_state.dir.is_null());
        s.navigate("Dashboard", cx);
    });
}

#[gpui::test]
fn attached_note_wraps_inside_inspector(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| {
        s.data["settings"]["general"]["sidebarCollapsed"] = json!(true);
        s.data["daemon"]["mode"] = json!("attached");
        s.browse_to("gdrive", "", "", cx);
        s.browser_state
            .remember_listing(json!([{"name":"schedule.pdf","path":"schedule.pdf"}]));
        s.browser_state.loaded = true;
        s.browser_state.quota_remote = "gdrive".into();
    });
    cx.update(|w, cx| {
        w.resize(gpui::size(px(1280.), px(860.)));
        w.bounds_changed(cx);
        w.draw(cx).clear(cx);
    });
    let inspector = cx.debug_bounds("file-inspector").unwrap();
    let note = cx.debug_bounds("transfer-note").unwrap();
    assert_eq!(inspector.right(), px(1280.));
    assert_eq!(inspector.bottom(), px(860.));
    assert!(note.right() < inspector.right(), "{note:?}");
    assert!(note.size.height >= px(36.), "{note:?}");
    assert!(cx.debug_bounds("file-preview").is_some());
    assert!(app.read_with(cx, |s, _| s.browser_ready()));
    cx.update(|w, cx| {
        w.resize(gpui::size(px(window_state::MIN_WIDTH), px(860.)));
        w.bounds_changed(cx);
        w.draw(cx).clear(cx);
    });
    assert!(cx.debug_bounds("file-preview").is_none());
    let identity = cx.debug_bounds("file-identity").unwrap();
    let actions = cx.debug_bounds("file-actions").unwrap();
    assert_eq!(identity.top(), actions.top());
    assert!(identity.right() < actions.left());
    app.update(cx, |s, _| {
        s.pending.insert("browse");
        assert!(!s.browser_ready());
    });
}

#[gpui::test]
fn dashboard_and_transfer_targets_survive_reconciliation(cx: &mut gpui::TestAppContext) {
    let (view, ref mut cx) = cx.add_window_view(Desktop::fixture);
    view.update(cx,|s,cx|{
        s.data["daemon"]=json!({"state":"running","mode":"attached","sessionId":"s","configId":"main"});
        s.data["remotes"]=json!([{"name":"first"},{"name":"drive"}]);
        s.data["remoteRevision"]=json!(1);
        for (from,path,query) in [
            ("Dashboard","Projects/Archive",""),
            ("Transfers","Projects","report.pdf"),
            ("Transfers","Projects/Other",""),
        ] {
            s.navigate(from,cx);
            s.browse_to("drive",path,query,cx);
            let dir=json!({"remote":"drive","path":path});
            assert_eq!(s.browser_state.dir,dir);
            s.browser_state.remember_listing(json!([{"name":"report.pdf","path":"Projects/report.pdf"},{"name":"image.png","path":"Projects/image.png"}]));
            s.browser_state.loaded=true;
            s.browser_state.quota_remote="drive".into();
            s.prepare_views(cx);
            assert_eq!(s.page,"Browser");
            assert_eq!(s.browser_state.trail.last(),Some(&dir));
            assert_eq!(s.browser_state.listing.query,query);
            assert_eq!(s.browser_state.listing.visible.len(),if query.is_empty(){2}else{1});
            s.edit_panel("mkdir",json!({"path":""}));
            s.dismiss();
            s.prepare_views(cx);
            assert_eq!(s.value("filter"),query);
            assert_eq!(s.browser_state.dir,dir);
        }
        s.data["remoteRevision"]=json!(2);
        s.sync_browser_session();
        assert_eq!(s.browser_state.dir,json!({"remote":"drive","path":"Projects/Other"}));
        assert!(s.browser_state.listing.visible.is_empty());
        s.data["daemon"]["configId"]=json!("other");
        s.sync_browser_session();
        assert!(s.browser_state.dir.is_null());
        s.navigate("Dashboard",cx);
    });
}

#[gpui::test]
fn saved_mount_and_job_open_while_offline(cx: &mut gpui::TestAppContext) {
    let (view, ref mut cx) = cx.add_window_view(Desktop::fixture);
    view.update(cx,|s,cx|{
        s.data["daemon"]=json!({"state":"stopped","mode":"managed"});
        s.data["remotes"]=json!([]);
        s.data["mounts"]=json!([]);
        s.data["runs"]=json!([]);
        let mount=json!({"id":"archive","name":"Archive","remote":"bucket","mountPoint":"X:\\","vfsCacheMode":"full","mountType":"cmount"});
        let job=json!({"id":"copy","name":"Copy","source":"bucket:in","destination":"bucket:out","mode":"copy","excludes":["*.tmp"]});
        s.data["settings"]["mounts"]=json!([mount]);
        s.data["settings"]["jobs"]=json!([job]);
        s.navigate("Storage",cx);
        s.open_mount("",mount,cx);
        assert_eq!(s.value("remote"),"bucket");
        assert_eq!(s.value("mountType"),"cmount");
        assert_eq!(s.value("id"),"archive");
        assert!(s.overlay(cx).is_some());
        s.navigate("Transfers",cx);
        s.open_job(job);
        assert_eq!(s.value("id"),"copy");
        assert_eq!(s.value("source"),"bucket:in");
        assert_eq!(s.value("excludes"),"*.tmp");
        assert!(s.overlay(cx).is_some());
    });
}

#[gpui::test]
fn browser_filter_survives_a_drawer(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| {
        s.browse_to("gdrive", "", "report", cx);
        loaded_directory(s, 5);
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let filter = app.read_with(cx, |s, _| s.field_handles.borrow()["filter"].clone());
    cx.update(|w, cx| w.focus(&filter, cx));
    app.update(cx, |s, cx| {
        s.edit_panel("mkdir", json!({}));
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    app.update(cx, |s, cx| {
        s.dismiss();
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    app.read_with(cx, |s, _| {
        assert_eq!(s.value("filter"), "report");
        assert_eq!(s.field_handles.borrow()["filter"], filter);
    });
    cx.update(|w, _| assert!(filter.is_focused(w)));
}
