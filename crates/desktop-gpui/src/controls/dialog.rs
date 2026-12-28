//! Drawers and centered modal dialogs, matching the renderer's Drawer and `.modal-dialog`.
use super::*;

const DRAWER_WIDTH: f32 = 530.;
const SCRIM_OPACITY: f32 = 0.78;

impl Desktop {
    pub(crate) fn modal_open(&self) -> bool {
        self.view["record"]["picker"].is_object() || self.view["catalog"] == true
    }
    /// Focus a modal's search field when it opens, and its opener when it closes.
    pub(crate) fn sync_modal_focus(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.modal_open() == self.modal_return.is_some() {
            return;
        }
        if let Some(opener) = self.modal_return.take() {
            w.focus(&opener, cx);
            return;
        }
        let search = if self.view["catalog"] == true {
            crate::storage::CATALOG_FILTER
        } else {
            "folderFilter"
        };
        if let Some(field) = self.field_handles.borrow().get(search) {
            self.modal_return = Some(w.focused(cx).unwrap_or_else(|| self.drawer_focus.clone()));
            w.focus(field, cx);
        }
    }
    fn dialog_busy(&self) -> bool {
        self.panel.is_some_and(|p| self.pending.contains(p))
    }
    fn scrim(&self, id: &'static str, cx: &mut Context<Self>) -> Stateful<Div> {
        let busy = self.dialog_busy();
        div()
            .id(id)
            .absolute()
            .inset_0()
            .occlude()
            .flex()
            .bg(self.theme.sunken.opacity(SCRIM_OPACITY))
            .on_click(cx.listener(move |s, _, _, cx| {
                if !busy {
                    s.dismiss_top();
                    cx.notify()
                }
            }))
    }
    /// The raised panel that owns focus. Only the topmost dialog traps Tab.
    fn dialog_panel(&self, id: &'static str, label: &str, top: bool) -> Stateful<Div> {
        let t = self.theme;
        self.card()
            .id(id)
            .when(top, |d| {
                d.track_focus(&self.drawer_focus)
                    .focus_visible(move |s| s.shadow(t.focus_ring_on(t.sunken)))
            })
            .tab_group()
            .tab_stop(false)
            .role(Role::Dialog)
            .aria_label(label.to_owned())
            .bg(t.raised)
            .border_color(t.border_strong)
            .on_click(|_, _, cx| cx.stop_propagation())
    }
    fn dialog_end(&self) -> Stateful<Div> {
        div()
            .id("drawer-end")
            .track_focus(&self.drawer_end)
            .tab_stop(false)
    }
    fn close_button(&self, label: &'static str, cx: &mut Context<Self>) -> Stateful<Div> {
        let busy = self.dialog_busy();
        self.icon_only("close-drawer", "x", label, cx, move |s, _| {
            if !busy {
                s.dismiss_top()
            }
        })
        .when(busy, |b| b.opacity(DISABLED_OPACITY))
    }
    /// A centered dialog over the current drawer. `content` follows a header with a close button.
    pub(crate) fn modal(
        &self,
        label: &'static str,
        close_label: &'static str,
        size: gpui::Size<f32>,
        heading: Div,
        content: Vec<AnyElement>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        self.scrim("modal-scrim", cx)
            .items_center()
            .justify_center()
            .p_4()
            .child(
                self.dialog_panel("modal", label, true)
                    .w(px(size.width))
                    .max_w(relative(1.))
                    .max_h(px(size.height).min(px(self.height) - px(64.)))
                    .overflow_hidden()
                    .child(
                        row()
                            .flex_none()
                            .px_4()
                            .py_3()
                            .gap_3()
                            .items_start()
                            .justify_between()
                            .border_b_1()
                            .border_color(self.theme.border)
                            .child(heading)
                            .child(self.close_button(close_label, cx)),
                    )
                    .children(content)
                    .child(self.dialog_end()),
            )
            .into_any_element()
    }
    pub(crate) fn drawer(
        &self,
        title: &str,
        description: &str,
        body: AnyElement,
        footer: AnyElement,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let t = self.theme;
        let top = !self.modal_open();
        self.scrim("scrim", cx)
            .justify_end()
            .p_3()
            .child(
                self.dialog_panel("drawer", title, top)
                    .w(px(DRAWER_WIDTH))
                    .max_w(relative(1.))
                    .child(
                        row()
                            .flex_none()
                            .px_5()
                            .py_4()
                            .gap_3()
                            .items_start()
                            .justify_between()
                            .border_b_1()
                            .border_color(t.border)
                            .child(
                                div()
                                    .min_w_0()
                                    .child(
                                        div()
                                            .min_h(px(28.5))
                                            .text_size(px(19.))
                                            .line_height(relative(1.5))
                                            .font_weight(FontWeight::BOLD)
                                            .child(title.to_owned()),
                                    )
                                    .when(!description.is_empty(), |d| {
                                        d.child(self.secondary(description.to_owned()))
                                    }),
                            )
                            .child(self.close_button("Close drawer", cx)),
                    )
                    .child(
                        self.scroll(div().id("drawer-body").min_h_0().px_5().pt_4().child(body))
                            // The body's own padding leaves room, so its controls stay in line with the footer.
                            .overlay(),
                    )
                    .when_some(self.error.clone(), |d, e| {
                        d.child(div().flex_none().px_5().pt_3().child(self.banner(e, true)))
                    })
                    .child(
                        div()
                            .flex_none()
                            .mx_5()
                            .mt_3()
                            .pt_3()
                            .pb_4()
                            .border_t_1()
                            .border_color(t.border)
                            .child(footer),
                    )
                    .when(top, |d| d.child(self.dialog_end())),
            )
            .into_any_element()
    }
    /// A drawer form. `ready` enables the submit button.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn editor(
        &self,
        title: &str,
        description: &str,
        body: Div,
        label: &'static str,
        ready: bool,
        cx: &mut Context<Self>,
        save: impl Fn(&mut Self, &mut Context<Self>) + 'static,
    ) -> AnyElement {
        let busy = self.dialog_busy();
        let footer = row()
            .justify_end()
            .child(
                self.button_when(!busy, "discard", "Cancel", false, cx, |s, _| {
                    if !s.dialog_busy() {
                        s.dismiss();
                    }
                }),
            )
            .child(self.button_when(
                ready && !busy,
                "submit",
                if busy { "Working…" } else { label },
                true,
                cx,
                move |s, cx| {
                    if s.editor_session_valid() {
                        save(s, cx)
                    }
                },
            ));
        self.drawer(
            title,
            description,
            body.into_any_element(),
            footer.into_any_element(),
            cx,
        )
    }
}
