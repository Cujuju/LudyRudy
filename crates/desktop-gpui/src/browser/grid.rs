use super::*;
const GRID_COLUMNS: usize = 4;
impl Desktop {
    pub(super) fn file_tile(
        &self,
        entry: &Rc<Entry>,
        index: usize,
        grid: bool,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let t = self.theme;
        let selected = self
            .browser_state
            .listing
            .current()
            .is_some_and(|e| Rc::ptr_eq(e, entry));
        let item = entry.clone();
        let mut tile = row()
            .id(("tile", index))
            .group("folder-tile")
            .focusable()
            .tab_stop(true)
            .role(Role::Button)
            .aria_label(text(&entry.data["name"]))
            .focus_visible(move |s| s.shadow(t.focus_ring_on(t.background)))
            .flex_1()
            .min_w_0()
            .relative()
            .px_2()
            .py_4()
            .border_1()
            .rounded(px(10.))
            .cursor_pointer()
            .border_color(if selected { t.accent_light } else { t.border })
            .bg(gpui::linear_gradient(
                135.,
                gpui::linear_color_stop(t.surface, 0.),
                gpui::linear_color_stop(t.sunken, 1.),
            ))
            .when(selected, |d| d.bg(t.accent.opacity(0.14)))
            .hover(move |s| s.border_color(t.accent_light).bg(t.accent.opacity(0.14)))
            .child(entry.preview(
                t,
                if grid {
                    listing::Preview::Grid
                } else {
                    listing::Preview::Shelf
                },
                self.scale,
            ))
            .on_click(cx.listener(move |s, ev: &gpui::ClickEvent, _, cx| {
                if item.folder && (!grid || ev.click_count() >= 2) {
                    s.enter_folder(&item);
                } else {
                    s.browser_state.listing.selected = Some(item.clone());
                }
                cx.notify()
            }));
        if entry.folder {
            let target = self.browser_state.child(entry);
            tile = tile.on_hover(
                cx.listener(move |s, hovered: &bool, _, cx| s.prefetch(&target, *hovered, cx)),
            );
        }
        let name = bold(text(&entry.data["name"])).truncate();
        if grid {
            tile = tile
                .flex_col()
                .justify_center()
                .min_h(px(124.))
                .child(name.max_w_full());
        } else {
            let item = entry.clone();
            tile = tile
                .min_h(px(82.))
                .child(
                    col().flex_1().min_w_0().gap_1().child(name).child(
                        self.muted(time(&entry.data["modTime"], false))
                            .text_size(px(11.))
                            .truncate(),
                    ),
                )
                .child(
                    div()
                        .id(("inspect", index))
                        .focusable()
                        .tab_stop(true)
                        .role(Role::Button)
                        .aria_label("Folder details")
                        .opacity(0.)
                        .group_hover("folder-tile", |d| d.opacity(1.))
                        .group(BUTTON_GROUP)
                        // Its own hover replaces the tile's.
                        .occlude()
                        .hover(move |d| {
                            d.opacity(1.)
                                .border_color(t.accent_light)
                                .bg(t.accent.opacity(0.14))
                        })
                        .focus_visible(move |d| d.opacity(1.).shadow(t.focus_ring()))
                        .absolute()
                        .right_0()
                        .top_0()
                        .flex()
                        .items_center()
                        .justify_center()
                        .size(px(24.))
                        .rounded(px(6.))
                        .border_1()
                        .border_color(gpui::transparent_black())
                        .child(t.icon_tint().icon("info", 14.))
                        .on_click(cx.listener(move |s, _, _, cx| {
                            cx.stop_propagation();
                            s.browser_state.listing.selected = Some(item.clone());
                            cx.notify();
                        })),
                );
        }
        tile
    }
    pub(super) fn grid(&self, cx: &mut Context<Self>) -> Scroll {
        let l = &self.browser_state.listing;
        let pages = l.visible.len().div_ceil(GRID_PAGE);
        let mut content = col().id("grid-files").flex_1().py_4().child(
            row()
                .child(bold("All items"))
                .child(self.muted(l.visible.len().to_string())),
        );
        if pages > 1 {
            content = content.child(
                row()
                    .justify_between()
                    .child(self.button("prev-grid", "Previous", false, cx, |s, _| {
                        let l = &mut s.browser_state.listing;
                        l.page = l.page.saturating_sub(1);
                        l.selected = None;
                    }))
                    .child(
                        row()
                            .child("Page")
                            .child(div().w(px(72.)).child(self.field(
                                "gridPage",
                                &(l.page + 1).to_string(),
                                false,
                                cx,
                            )))
                            .child(format!("of {pages}"))
                            .child(self.button("go-grid", "Go", false, cx, move |s, _| {
                                if let Ok(page) = s.value("gridPage").parse::<usize>() {
                                    s.browser_state.listing.page = page.clamp(1, pages) - 1;
                                    s.browser_state.listing.selected = None;
                                }
                                s.fields.remove("gridPage");
                            })),
                    )
                    .child(self.button("next-grid", "Next", false, cx, move |s, _| {
                        let l = &mut s.browser_state.listing;
                        l.page = (l.page + 1).min(pages - 1);
                        l.selected = None;
                    })),
            );
        }
        let start = l.page * GRID_PAGE;
        for (r, items) in l.visible[start..(start + GRID_PAGE).min(l.visible.len())]
            .chunks(GRID_COLUMNS)
            .enumerate()
        {
            let mut line = row().gap_3().flex_none();
            for (i, entry) in items.iter().enumerate() {
                line = line.child(self.file_tile(entry, start + r * GRID_COLUMNS + i, true, cx));
            }
            for _ in items.len()..GRID_COLUMNS {
                line = line.child(div().flex_1());
            }
            content = content.child(line);
        }
        self.scroll(content)
    }
}
