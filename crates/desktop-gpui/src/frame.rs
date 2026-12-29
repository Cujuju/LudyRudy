mod feedback;
mod layer;
use layer::layer;
mod sidebar;
#[cfg(test)]
mod tests;
mod tile;
mod titlebar;
use super::*;
use gpui::{ClickEvent, KeyDownEvent, WindowAppearance, linear_color_stop, linear_gradient, white};
pub(crate) use titlebar::Tip;
#[cfg(test)]
pub(crate) use titlebar::show_window_controls;

pub(crate) const PAGE_MARGIN: f32 = 12.;
const TILES: [(&str, u32, u32); 6] = [
    ("layout-dashboard", 0x8b7cff, 0x5b3fd6),
    ("hard-drive", 0x1e9be8, 0x2559d9),
    ("folder-open", 0xdd7210, 0xc2410c),
    ("arrow-left-right", 0x0e9f7e, 0x047857),
    ("scroll-text", 0xe64472, 0xb3134a),
    ("settings", 0x78849a, 0x4b5563),
];

impl Desktop {
    fn advance_focus(&self, reverse: bool, w: &mut Window, cx: &mut Context<Self>) {
        if self.panel.is_some() {
            cujuju_ui::modal::cycle_panel_focus(
                &self.drawer_focus,
                &self.drawer_end,
                reverse,
                w,
                cx,
            );
        } else if reverse {
            w.focus_prev(cx)
        } else {
            w.focus_next(cx)
        }
    }
    fn toggle_sidebar(&mut self, cx: &mut Context<Self>) {
        let collapsed = self.data["settings"]["general"]["sidebarCollapsed"] == true;
        self.invoke(
            "updateGeneral",
            json!([{"sidebarCollapsed": !collapsed}]),
            cx,
        )
    }
}
impl Render for Desktop {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.width = window.viewport_size().width.into();
        self.height = window.viewport_size().height.into();
        self.scale = window.scale_factor();
        let active = self
            .field_handles
            .borrow()
            .iter()
            .find_map(|(k, h)| h.is_focused(window).then(|| k.clone()));
        if active != self.active_field
            && let Some(old) = self
                .active_field
                .as_ref()
                .and_then(|key| self.editors.get_mut().get(key))
        {
            old.input.update(cx, |editor, cx| {
                gpui::EntityInputHandler::unmark_text(editor, window, cx)
            });
        }
        self.active_field = active;
        self.field_handles.get_mut().clear();
        let old_theme = self.theme.id;
        self.system_light = matches!(
            window.appearance(),
            WindowAppearance::Light | WindowAppearance::VibrantLight
        );
        self.theme = Theme::resolve(
            string(&self.data["settings"]["general"]["theme"]),
            self.system_light,
        );
        let t = self.theme;
        let palette = cujuju_ui::theme::Theme {
            bg: t.background.into(),
            surface: t.surface.into(),
            surface_2: t.raised.into(),
            border: t.border.into(),
            text: t.text.into(),
            muted: t.text.into(),
            accent: t.accent.into(),
            green: t.green.into(),
            red: t.red.into(),
        };
        if cujuju_ui::theme::theme(window, cx) != palette {
            palette.apply_to(window, cx);
        }
        self.prepare_views(cx);
        self.sync_chart_clock(cx);
        self.remember_views(cx);
        if old_theme != self.theme.id {
            self.deliver(Vec::new(), cx);
        }
        let page = match self.page {
            "Storage" => self.storage(cx),
            "Browser" => self.browser(cx),
            "Transfers" => self.transfers(cx),
            "Logs" => self.logs(cx),
            "Settings" => self.settings(cx),
            _ => self.dashboard(window, cx),
        };
        let mut content = col()
            .flex_1()
            .size_full()
            .min_w_0()
            .min_h_0()
            .pl(px(PAGE_MARGIN))
            .when(self.page != "Storage", |d| {
                d.py(px(PAGE_MARGIN)).pr(px(PAGE_MARGIN))
            });
        content = self.feedback(content, cx);
        let overlay = self.overlay(cx);
        let covered = overlay.is_some();
        let mut body = div()
            .relative()
            .flex()
            .flex_1()
            .min_h_0()
            .child(layer("navigation-layer", covered, self.sidebar(cx)))
            .child(layer("page-layer", covered, content.child(page)));
        let mut modal = None;
        if self.panel == Some("bandwidthLimit") {
            if self.previous_focus.is_none()
                && let Some(field) = self.field_handles.borrow().get("rate")
            {
                self.previous_focus =
                    Some(window.focused(cx).unwrap_or_else(|| self.focus.clone()));
                window.focus(field, cx);
            }
        } else if let Some(overlay) = overlay {
            if self.previous_focus.is_none() {
                self.previous_focus =
                    Some(window.focused(cx).unwrap_or_else(|| self.focus.clone()));
                window.focus(&self.drawer_focus, cx);
            }
            modal = self.modal_overlay(cx);
            self.sync_modal_focus(window, cx);
            body = body.child(layer("drawer-layer", modal.is_some(), overlay));
        } else if let Some(previous) = self.previous_focus.take() {
            window.focus(&previous, cx);
        }
        self.editors
            .get_mut()
            .retain(|key, _| self.field_handles.get_mut().contains_key(key));
        col()
            .id("app")
            .role(Role::Application)
            .aria_label("LudyRudy")
            .track_focus(&self.focus)
            .relative()
            .size_full()
            .gap_0()
            .text_size(px(13.))
            .line_height(px(19.5))
            .text_color(t.text)
            .bg(t.background)
            .when(cfg!(windows), |d| d.font_family("Segoe UI"))
            .on_key_down(cx.listener(|s, e: &KeyDownEvent, w, cx| {
                let k = &e.keystroke;
                match k.key.as_str() {
                    "tab" => {
                        if string(&s.view["dropdown"]).starts_with("select-") {
                            s.view["dropdown"] = Value::Null;
                        }
                        s.advance_focus(k.modifiers.shift, w, cx);
                    }
                    "escape" if s.view["dropdown"].is_string() => s.view["dropdown"] = Value::Null,
                    "escape" if s.panel.is_some_and(|p| !s.pending.contains(p)) => s.dismiss_top(),
                    "b" if (k.modifiers.control || k.modifiers.platform)
                        && !k.modifiers.alt
                        && !k.modifiers.shift
                        && !e.is_held
                        && s.panel.is_none() =>
                    {
                        s.toggle_sidebar(cx)
                    }
                    _ => return,
                }
                cx.stop_propagation();
                cx.notify();
            }))
            .child(layer(
                "title-layer",
                modal.is_some(),
                self.titlebar(window, covered, cx),
            ))
            .child(body)
            .children(modal)
    }
}
