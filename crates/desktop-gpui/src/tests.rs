use super::*;

#[gpui::test]
fn dashboard_route_nodes_fit(cx: &mut gpui::TestAppContext) {
    let (_, ref mut cx) = cx.add_window_view(Desktop::fixture);
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let map = cx.debug_bounds("drive-map").unwrap();
    let first = cx.debug_bounds("drive-0").unwrap();
    let last = cx.debug_bounds("drive-2").unwrap();
    let inset = px(8.);
    assert!(first.top() + inset >= map.top(), "{first:?} {map:?}");
    assert!(last.bottom() - inset <= map.bottom(), "{last:?} {map:?}");
}

#[gpui::test]
fn drive_bay_tracks_page_width_and_profile_identity(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    app.update(cx, |s, _| {
        s.data["settings"]["general"]["sidebarCollapsed"] = json!(false);
        s.data["settings"]["mounts"][1]["id"] = json!("second");
    });
    let mut height = px(0.);
    for width in [901., 900., 751., 750., 570.] {
        cx.update(|w, cx| {
            w.resize(gpui::size(px(width + 166. + 24.), px(860.)));
            w.bounds_changed(cx);
            w.draw(cx).clear(cx);
        });
        assert_eq!(cx.debug_bounds("drive-host").is_some(), width > 900.);
        let details = cx.debug_bounds("mount-details").unwrap();
        assert!(
            (details.size.width - px((width * 0.36).min(290.))).abs() <= px(1.),
            "{details:?}"
        );
        let route = cx.debug_bounds("drive-0").unwrap();
        if width > 900. {
            let branch = cx.debug_bounds("branch-0").unwrap();
            assert_eq!(branch.size.height, route.size.height);
        }
        if width == 751. {
            height = route.size.height;
        }
        if width <= 750. {
            assert!(route.size.height > height);
        }
    }
    let second = cx.debug_bounds("drive-1").unwrap();
    cx.simulate_click(second.center(), Default::default());
    app.update(cx, |s, cx| {
        s.data["settings"]["mounts"]
            .as_array_mut()
            .unwrap()
            .swap(0, 1);
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    assert!(cx.debug_bounds("details-profile:second").is_some());
}

#[gpui::test]
fn dashboard_progress_at_minimum_size(cx: &mut gpui::TestAppContext) {
    let (app, ref mut cx) = cx.add_window_view(Desktop::fixture);
    cx.simulate_accessibility_activation();
    app.update(cx, |s, cx| {
        s.data["settings"]["general"]["sidebarCollapsed"] = json!(false);
        s.data["stats"]["transferring"] = json!([
            {"name":"sample-file","bytes":15,"size":10},
            {"name":"sample-file","bytes":5,"size":0},
            {"name":"third","bytes":5,"size":20}
        ]);
        cx.notify();
    });
    let tree = cx.update(|w, cx| {
        w.resize(gpui::size(
            px(window_state::MIN_WIDTH),
            px(window_state::MIN_HEIGHT),
        ));
        w.bounds_changed(cx);
        w.draw(cx).clear(cx);
        w.debug_a11y_tree_json().unwrap()
    });
    let tree: Value = serde_json::from_str(&tree).unwrap();
    let bars: Vec<_> = tree["nodes"]
        .as_object()
        .unwrap()
        .values()
        .map(|node| &node["aria"])
        .filter(|aria| aria["role"] == "ProgressIndicator")
        .collect();
    assert_eq!(bars.len(), 3);
    for (name, value, maximum) in [
        ("sample-file", 10., 10.),
        ("sample-file", 0., 1.),
        ("third", 5., 20.),
    ] {
        assert!(bars.iter().any(|bar| bar["label"] == name
            && bar["numeric_value"] == value
            && bar["min_numeric_value"] == 0.
            && bar["max_numeric_value"] == maximum));
    }
    let panel = cx.debug_bounds("Transfer activity").unwrap();
    let link = cx.debug_bounds("go-Transfers").unwrap();
    let first = cx.debug_bounds("activity-0").unwrap();
    let second = cx.debug_bounds("activity-1").unwrap();
    assert!(link.right() <= panel.right() && link.bottom() <= first.top());
    assert!(first.bottom() <= second.top() && second.bottom() > panel.bottom());
}

#[gpui::test]
fn drawer_confines_focus_and_escape_restores_it(cx: &mut gpui::TestAppContext) {
    let (view, ref mut cx) = cx.add_window_view(Desktop::fixture);
    let original = cx.update(|w, cx| w.focused(cx).unwrap());
    view.update(cx, |s, cx| {
        s.edit_panel("mkdir", json!({"path":""}));
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    for stroke in ["shift-tab", "tab", "tab", "tab", "tab", "tab", "shift-tab"] {
        cx.simulate_keystrokes(stroke);
        cx.update(|w, cx| {
            let focus = &view.read(cx).drawer_focus;
            assert!(focus.contains_focused(w, cx));
            assert!(!focus.is_focused(w));
        });
    }
    cx.simulate_keystrokes("escape");
    cx.update(|w, cx| {
        assert!(view.read(cx).panel.is_none());
        assert!(original.is_focused(w));
    });
}

#[gpui::test]
fn provider_catalog_focuses_search_and_restores_its_opener(cx: &mut gpui::TestAppContext) {
    let (view, ref mut cx) = cx.add_window_view(Desktop::fixture);
    cx.simulate_accessibility_activation();
    let draw = |cx: &mut gpui::VisualTestContext| {
        // The first draw moves focus. The second marks the focused field as active.
        cx.update(|w, cx| {
            w.draw(cx).clear(cx);
            w.draw(cx).clear(cx);
        })
    };
    view.update(cx, |s, cx| {
        s.edit_panel("createRemote", json!({}));
        s.results.insert(
            "remoteEditor",
            json!({"providers":[{"name":"drive","description":""},{"name":"s3","description":""}]}),
        );
        cx.notify();
    });
    draw(cx);
    let check = |cx: &mut gpui::VisualTestContext, drawer: bool, catalog: bool| {
        cx.update(|w, _| {
            let tree = w.last_a11y_tree_update().unwrap();
            let visible = |label| {
                let (id, _) = tree
                    .nodes
                    .iter()
                    .find(|(_, n)| n.label() == Some(label))
                    .unwrap();
                let mut current = id;
                while let Some((parent, node)) = tree
                    .nodes
                    .iter()
                    .find(|(_, n)| n.children().contains(current))
                {
                    if node.is_hidden() {
                        return false;
                    }
                    current = parent;
                }
                true
            };
            if catalog {
                assert!(visible("Filter providers"));
            }
            if drawer {
                assert_eq!(visible("Add remote"), !catalog);
            }
            for label in ["Storage", "New mount", "Restart"] {
                assert_eq!(visible(label), !drawer, "{label}");
            }
            if frame::show_window_controls(w.window_decorations()) {
                for label in ["Minimize", "Maximize", "Close"] {
                    assert_eq!(visible(label), !catalog, "{label}");
                }
            }
        })
    };
    check(cx, true, false);
    let opener = cx.update(|w, cx| w.focused(cx)).unwrap();
    view.update(cx, |s, cx| {
        s.view["catalog"] = json!(true);
        cx.notify();
    });
    draw(cx);
    check(cx, true, true);
    cx.simulate_input("s3");
    view.update(cx, |s, _| {
        assert_eq!(s.value(crate::storage::CATALOG_FILTER), "s3");
    });
    cx.simulate_keystrokes("escape");
    draw(cx);
    cx.update(|w, cx| {
        assert_eq!(view.read(cx).panel, Some("createRemote"));
        assert_eq!(view.read(cx).value(crate::storage::CATALOG_FILTER), "");
        assert!(opener.is_focused(w));
    });
    check(cx, true, false);
    cx.simulate_keystrokes("escape");
    draw(cx);
    check(cx, false, false);
}

#[gpui::test]
fn native_text_in_folder_editor(cx: &mut gpui::TestAppContext) {
    let (view, ref mut cx) = cx.add_window_view(Desktop::fixture);
    view.update(cx, |s, cx| {
        s.edit_panel("mkdir", json!({"path":""}));
        cx.notify();
    });
    cx.update(|w, cx| {
        w.draw(cx).clear(cx);
        let handle = view.read(cx).field_handles.borrow()["path"].clone();
        w.focus(&handle, cx);
        w.draw(cx).clear(cx);
    });
    cx.simulate_keystrokes("a b space c");
    cx.update(|_, cx| assert_eq!(view.read(cx).value("path"), "ab c"));
    cx.simulate_keystrokes("left backspace");
    cx.update(|_, cx| assert_eq!(view.read(cx).value("path"), "abc"));
}

#[gpui::test]
fn folder_editor_uses_clicked_row_and_visual_navigation(cx: &mut gpui::TestAppContext) {
    let (view, ref mut cx) = cx.add_window_view(Desktop::fixture);
    view.update(cx, |s, cx| {
        s.edit_panel("mkdir", json!({"path":"東京\nsecond\nthird"}));
        cx.notify();
    });
    cx.update(|w, cx| w.draw(cx).clear(cx));
    let field = cx.debug_bounds("field-path").unwrap();
    let left = field.left() + px(4.);
    cx.simulate_click(gpui::point(left, field.center().y), Default::default());
    cx.simulate_input("😀");
    cx.update(|_, cx| assert_eq!(view.read(cx).value("path"), "東京\n😀second\nthird"));
    cx.simulate_keystrokes("end shift-home");
    cx.simulate_input("new");
    cx.update(|_, cx| assert_eq!(view.read(cx).value("path"), "東京\nnew\nthird"));
    cx.simulate_keystrokes("home up shift-enter");
    cx.update(|_, cx| assert_eq!(view.read(cx).value("path"), "\n東京\nnew\nthird"));
    cx.simulate_keystrokes("down end");
    cx.simulate_input("!");
    cx.update(|_, cx| assert_eq!(view.read(cx).value("path"), "\n東京\nnew!\nthird"));
}

#[gpui::test]
fn path_enter_checks_session_before_submitting(cx: &mut gpui::TestAppContext) {
    let (view, ref mut cx) = cx.add_window_view(Desktop::fixture);
    view.update(cx, |s, cx| {
        s.edit_panel("moveFile", json!({"path":"report.txt"}));
        s.view["scope"] = json!("previous");
        cx.notify();
    });
    cx.update(|w, cx| {
        w.draw(cx).clear(cx);
        let handle = view.read(cx).field_handles.borrow()["path"].clone();
        w.focus(&handle, cx);
        w.draw(cx).clear(cx);
    });
    cx.simulate_keystrokes("enter");
    view.update(cx, |s, _| {
        assert!(s.error.as_ref().unwrap().contains("Daemon changed"));
        assert_eq!(s.value("path"), "report.txt");
        s.view["scope"] = s.data["daemon"]["sessionId"].clone();
    });
    cx.simulate_keystrokes("enter");
    cx.update(|_, cx| assert!(view.read(cx).panel.is_none()));
}
