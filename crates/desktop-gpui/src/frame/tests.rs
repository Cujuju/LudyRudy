use super::*;

#[gpui::test]
fn sidebar_styles_keep_navigation_stable_on_hover(cx: &mut gpui::TestAppContext) {
    cx.update(|cx| tokio_bridge::init(cx).unwrap());
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    for theme in ["tonal", "light"] {
        for style in ["glass", "neon-ink", "relay", "tiles"] {
            app.update(cx, |s, cx| {
                s.data["settings"]["general"]["theme"] = json!(theme);
                s.data["settings"]["general"]["sidebarIcons"] = json!(style);
                s.data["settings"]["general"]["sidebarCollapsed"] = json!(true);
                cx.notify();
            });
            cx.update(|w, cx| w.draw(cx).clear(cx));
            let bounds = cx.debug_bounds("Storage").unwrap();
            cx.update(|w, cx| {
                w.dispatch_mouse_move(bounds.center(), cx);
                w.draw(cx).clear(cx);
            });
            assert_eq!(cx.debug_bounds("Storage"), Some(bounds));
            cx.simulate_click(bounds.center(), Default::default());
            cx.update(|w, cx| w.draw(cx).clear(cx));
            app.update(cx, |s, _| assert_eq!(s.page, "Storage"));
            assert_eq!(cx.debug_bounds("Storage"), Some(bounds));
            let home = cx.debug_bounds("Dashboard").unwrap();
            cx.simulate_click(home.center(), Default::default());
        }
    }
}
#[test]
fn inventory_warnings_are_scoped_to_visible_data() {
    let keys = |page| {
        feedback::sources(page)
            .iter()
            .map(|(key, _)| *key)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        keys("Dashboard"),
        ["remotes", "mounts", "stats", "bandwidth"]
    );
    assert_eq!(keys("Storage"), ["remotes", "mounts"]);
    assert_eq!(keys("Transfers"), ["stats", "bandwidth"]);
    assert_eq!(keys("Browser"), ["remotes"]);
    assert!(keys("Logs").is_empty() && keys("Settings").is_empty());
}

#[gpui::test]
fn titlebar_matches_managed_and_attached_states(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    for (mode, state, expected) in [
        ("attached", "stopped", vec!["Reconnect"]),
        ("attached", "running", vec!["Stop", "Restart"]),
        ("managed", "stopped", vec!["Start", "Restart"]),
    ] {
        app.update(cx, |s, cx| {
            s.data["daemon"]["mode"] = json!(mode);
            s.data["daemon"]["state"] = json!(state);
            cx.notify();
        });
        cx.update(|w, cx| w.draw(cx).clear(cx));
        let visible = ["Start", "Stop", "Restart", "Reconnect"]
            .into_iter()
            .filter(|id| cx.debug_bounds(id).is_some())
            .collect::<Vec<_>>();
        assert_eq!(visible, expected);
    }
}

#[gpui::test]
fn appearance_respects_page_margins_and_preview_breakpoints(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, cx| {
        s.section = "Appearance";
        s.data["settings"]["general"]["sidebarCollapsed"] = json!(true);
        s.navigate("Settings", cx);
    });
    cx.update(|w, cx| {
        w.resize(gpui::size(px(1280.), px(988.)));
        w.bounds_changed(cx);
        w.draw(cx).clear(cx);
    });
    let hero = cx.debug_bounds("hero").unwrap();
    let preview = cx.debug_bounds("preview").unwrap();
    assert_eq!(hero.left(), px(299.));
    assert_eq!(hero.right(), px(1268.));
    assert!(
        (preview.size.width - px(478.)).abs() <= px(1.),
        "{preview:?}"
    );
    let card = cx.debug_bounds("theme-dark").unwrap();
    assert!((card.size.width - px(233.)).abs() <= px(1.), "{card:?}");
    assert!((card.size.height - px(172.)).abs() <= px(1.), "{card:?}");
    app.update(cx, |s, cx| {
        s.data["settings"]["general"]["sidebarCollapsed"] = json!(false);
        cx.notify();
    });
    cx.update(|w, cx| {
        w.resize(gpui::size(px(760.), px(650.)));
        w.bounds_changed(cx);
        w.draw(cx).clear(cx);
    });
    assert_eq!(cx.debug_bounds("hero").unwrap().left(), px(178.));
    assert!(cx.debug_bounds("preview").is_none());
}

#[gpui::test]
fn dashboard_quota_does_not_occupy_browser_quota_slot(cx: &mut gpui::TestAppContext) {
    cx.update(|cx| tokio_bridge::init(cx).unwrap());
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    let browser_value = json!({"total":1,"free":0,"used":1});
    app.update(cx, |s, cx| {
        s.results.insert("quota", browser_value.clone());
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let point = cx.debug_bounds("quota-gdrive").unwrap().center();
    cx.simulate_click(point, Default::default());
    cx.update(|w, cx| w.draw(cx).clear(cx));
    assert!(cx.debug_bounds("quota-gdrive").is_none());
    assert!(cx.debug_bounds("quota-gdrive-vault").is_some());
    app.update(cx, |s, cx| {
        assert_eq!(s.answer("quota"), &browser_value);
        assert!(!s.pending.contains("quota"));
        s.data["remoteRevision"] = json!(999);
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    assert!(cx.debug_bounds("quota-gdrive").is_some());
}

#[gpui::test]
fn navigation_buttons_keep_their_invoke_action(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    let mounts = app.update(cx, |s, _| list(&s.data["mounts"]).len());
    assert!(mounts > 0);
    cx.simulate_accessibility_activation();
    for (page, extra) in [("Settings", "General"), ("Storage", "Personal Vault")] {
        app.update(cx, |app, _| {
            app.page = page;
            app.section = "General";
        });
        cx.update(|w, cx| {
            w.draw(cx).clear(cx);
            let tree = w.last_a11y_tree_update().unwrap();
            for label in PAGES.into_iter().chain([extra]) {
                let (_, node) = tree
                    .nodes
                    .iter()
                    .find(|(_, n)| n.role() == Role::Button && n.label() == Some(label))
                    .unwrap_or_else(|| panic!("missing {label} on {page}"));
                assert!(
                    node.supports_action(gpui::AccessibleAction::Click),
                    "{label}"
                );
                assert_eq!(node.is_selected(), None, "{label}");
                let description = node.description().unwrap_or_default();
                if PAGES.contains(&label) {
                    assert_eq!(description.starts_with("Current"), label == page, "{label}");
                }
                if label == "Storage" {
                    assert!(description.ends_with(&format!("{mounts} active")));
                }
            }
        });
    }
}
