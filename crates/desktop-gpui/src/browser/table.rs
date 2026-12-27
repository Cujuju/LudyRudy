use super::*;

const ROW_HEIGHT: f32 = 53.;
const METADATA_WIDTH: f32 = 88.;
const MODIFIED_WIDTH: f32 = 128.;
const SHELF_HEADING_HEIGHT: f32 = 23.;

// UniformList lays each row out as a separate root. Give it the same containing width and insets as the header.
fn file_strip() -> Div {
    row()
        .w_full()
        .gap_0()
        .pl_4()
        .border_1()
        .border_color(gpui::transparent_black())
}

const NAME_MIN: f32 = 96.;
const STRIP_INSETS: f32 = 18.;
fn table_width(columns: [bool; 8]) -> f32 {
    let mut minimum = NAME_MIN + STRIP_INSETS;
    for (i, (key, _)) in COLUMNS.iter().enumerate().skip(1) {
        if columns[i] {
            minimum += if *key == "modTime" {
                MODIFIED_WIDTH
            } else {
                METADATA_WIDTH
            };
        }
    }
    minimum
}
fn cell(key: &str) -> Div {
    column(key).truncate()
}
/// A cell that does not clip, so focus rings show.
fn column(key: &str) -> Div {
    match key {
        "name" => div().flex_1().min_w(px(NAME_MIN)),
        "modTime" => div().flex_none().px_2().w(px(MODIFIED_WIDTH)),
        _ => div().flex_none().px_2().w(px(METADATA_WIDTH)),
    }
}
impl Desktop {
    fn column_menu(&self, cx: &mut Context<Self>) -> Div {
        let mut menu = row().flex_wrap().p_2().bg(self.theme.raised).rounded_md();
        for (i, (_, label)) in COLUMNS.iter().copied().enumerate().skip(1) {
            menu = menu.child(self.button(
                format!("toggle-{i}"),
                label,
                self.browser_state.listing.columns()[i],
                cx,
                move |s, _| {
                    let l = &mut s.browser_state.listing;
                    let mut columns = l.columns();
                    columns[i] = !columns[i];
                    l.columns = Some(columns);
                    if !columns[l.sort] {
                        l.choose_sort(0);
                    }
                },
            ));
        }
        menu.child(self.button("reset-columns", "Reset", false, cx, |s, _| {
            let l = &mut s.browser_state.listing;
            l.columns = None;
            if !l.columns()[l.sort] {
                l.choose_sort(0);
            }
        }))
    }
    pub(super) fn file_table(&self, cx: &mut Context<Self>) -> Div {
        let l = &self.browser_state.listing;
        let t = self.theme;
        let mut pane = col().gap_2().flex_1().min_h_0();
        let folders = l.folders.len();
        if folders > 0 {
            let mut shelf = row()
                .mt_4()
                .child(
                    self.text_button("folders", "", cx, |s, _| {
                        let l = &mut s.browser_state.listing;
                        l.collapsed = !l.collapsed;
                    })
                    .aria_label("Folders")
                    .text_color(t.text)
                    .h(px(SHELF_HEADING_HEIGHT))
                    .child(icon(
                        if l.collapsed {
                            "chevron-right"
                        } else {
                            "chevron-down"
                        },
                        14.,
                        t.text,
                    ))
                    .child(bold("Folders").text_size(px(15.))),
                )
                .child(self.muted(folders.to_string()));
            if folders > FOLDER_LIMIT {
                shelf = shelf.child(
                    self.button(
                        "all-folders",
                        if l.show_folders {
                            "Back to files".into()
                        } else {
                            format!("Show all {folders} folders")
                        },
                        false,
                        cx,
                        |s, _| {
                            s.browser_state.temporary_scroll = Default::default();
                            let l = &mut s.browser_state.listing;
                            l.show_folders = !l.show_folders;
                            l.selected = None;
                            l.collapsed = false;
                        },
                    )
                    .ml_auto(),
                );
            }
            pane = pane.child(shelf);
            if !l.show_folders && !l.collapsed {
                pane = pane.child(
                    row().gap_3().children(
                        l.folders
                            .iter()
                            .take(FOLDER_LIMIT)
                            .enumerate()
                            .map(|(i, e)| self.file_tile(e, i, false, cx)),
                    ),
                );
            }
        }
        let mut line = row()
            .mt_2()
            .when(folders == 0, |d| d.mt_4())
            .mb_1()
            .h(px(22.));
        if !l.show_folders {
            line = line
                .child(bold("Files").text_size(px(15.)))
                .child(self.muted(l.files.len().to_string()));
        }
        pane = pane.child(
            line.child(
                self.text_button("columns", "", cx, |s, _| {
                    s.view["dropdown"] = if s.view["dropdown"] == "columns" {
                        Value::Null
                    } else {
                        json!("columns")
                    };
                })
                .aria_label("Columns")
                .h(px(22.))
                .text_color(t.secondary)
                .text_size(px(12.))
                .child(icon("columns-3", 14., t.secondary))
                .child("Columns")
                .ml_auto(),
            ),
        );
        if self.view["dropdown"] == "columns" {
            pane = pane.child(self.column_menu(cx));
        }
        let columns = l.columns();
        let mut header = file_strip()
            .h(px(34.))
            .rounded_md()
            .bg(t.sunken)
            .font_weight(FontWeight::SEMIBOLD)
            .text_size(px(11.))
            .text_color(t.secondary);
        for (i, (key, label)) in COLUMNS
            .iter()
            .copied()
            .enumerate()
            .filter(|(i, _)| columns[*i])
        {
            let arrow = if i != l.sort {
                "arrow-up-down"
            } else if l.descending {
                "arrow-down"
            } else {
                "arrow-up"
            };
            header = header.child(
                column(key).flex().items_center().child(
                    row()
                        .min_w_0()
                        .id(("sort", i))
                        .focusable()
                        .tab_stop(true)
                        .role(Role::Button)
                        .aria_label(label)
                        .cursor_pointer()
                        .focus_visible(move |s| s.shadow(t.focus_ring_on(t.sunken)))
                        .when(i == l.sort, |d| d.text_color(t.text))
                        .hover(move |s| s.text_color(t.text))
                        .group(key)
                        .gap_1()
                        .child(div().min_w_0().truncate().child(label))
                        .child(
                            div()
                                .flex_none()
                                .when(i != l.sort, |d| {
                                    d.opacity(0.).group_hover(key, |s| s.opacity(1.))
                                })
                                .child(icon(
                                    arrow,
                                    13.,
                                    if i == l.sort { t.accent_light } else { t.text },
                                )),
                        )
                        .on_click(cx.listener(move |s, _, _, cx| {
                            s.browser_state.listing.choose_sort(i);
                            cx.notify();
                        })),
                ),
            );
        }
        let rows = l.rows().clone();
        let selected_fill = t.page_fill(t.accent.opacity(0.14));
        let selected = l.current().cloned();
        let entity = cx.weak_entity();
        let list = gpui::uniform_list("files", rows.len(), move |range, _, _| {
            range
                .map(|i| {
                    let entry = &rows[i];
                    let item = entry.clone();
                    let entity = entity.clone();
                    let mut line = file_strip()
                        .id(("file", i))
                        .focusable()
                        .tab_stop(true)
                        .role(Role::Button)
                        .aria_label(text(&entry.data["name"]))
                        .focus_visible(move |s| s.border_color(t.accent_light))
                        .h(px(ROW_HEIGHT))
                        .cursor_pointer()
                        .relative()
                        .child(
                            div()
                                .absolute()
                                .bottom_0()
                                .left_0()
                                .right_0()
                                .h_px()
                                .bg(t.border),
                        )
                        .hover(move |s| s.bg(t.input.opacity(0.45)))
                        .when(
                            selected.as_ref().is_some_and(|e| Rc::ptr_eq(e, entry)),
                            |s| {
                                s.bg(selected_fill)
                                    .rounded_md()
                                    .border_1()
                                    .border_color(t.accent.opacity(0.52))
                            },
                        )
                        .on_click(move |ev, _, cx| {
                            let _ = entity.update(cx, |s, cx| {
                                if item.folder && ev.click_count() >= 2 {
                                    s.enter_folder(&item);
                                } else {
                                    s.browser_state.listing.selected = Some(item.clone());
                                }
                                cx.notify();
                            });
                        });
                    line = line.child(
                        cell("name").flex().items_center().child(
                            row()
                                .min_w_0()
                                // Text follows the pointer only in elements with an id.
                                .id(("file-name", i))
                                .hover(move |s| s.text_color(t.accent_text()))
                                .child(
                                    row()
                                        .size(px(28.))
                                        .flex_none()
                                        .justify_center()
                                        .bg(t.input.opacity(0.45))
                                        .rounded_md()
                                        .child(entry.art(t, 20.)),
                                )
                                .child(bold(text(&entry.data["name"])).truncate()),
                        ),
                    );
                    for (i, (key, _)) in COLUMNS.iter().enumerate().skip(1) {
                        if columns[i] {
                            line = line.child(
                                cell(key)
                                    .text_color(t.secondary)
                                    .text_size(px(12.))
                                    .child(entry.cell(key)),
                            );
                        }
                    }
                    line
                })
                .collect()
        })
        .track_scroll(self.browser_state.table_scroll())
        .flex_1()
        .w_full();
        let scroll = self.browser_state.table_scroll().0.borrow();
        pane.child(table_viewport(
            table_width(columns),
            header,
            list,
            &scroll.base_handle,
            t,
        ))
    }
}
fn table_viewport(
    min: f32,
    header: Div,
    list: impl IntoElement,
    rows: &gpui::ScrollHandle,
    t: Theme,
) -> Scroll {
    let table = col()
        .id("metadata-table")
        .gap_0()
        .size_full()
        .min_w(px(min))
        .child(header.flex_none())
        .child(list);
    let viewport = col()
        .id("metadata-scroll")
        .flex_1()
        .min_h_0()
        .w_full()
        .child(Scroll::list(table, rows, t));
    Scroll::new(viewport, gpui::Axis::Horizontal, t)
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Alignment;
    const WIDTH: f32 = 891.;
    fn strip(selector: &'static str) -> Div {
        file_strip()
            .debug_selector(|| selector.into())
            .h(px(ROW_HEIGHT))
            .child(cell("name").child(div().w(px(60.))))
            .child(cell("type").debug_selector(|| format!("{selector}-type")))
            .child(cell("size"))
            .child(cell("modTime"))
    }
    impl Render for Alignment {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            col().w(px(WIDTH)).h(px(200.)).child(table_viewport(
                table_width(Listing::default().columns()),
                strip("header"),
                gpui::uniform_list("rows", 1, |_, _, _| vec![strip("file")])
                    .flex_1()
                    .w_full(),
                &gpui::ScrollHandle::new(),
                Theme::resolve("dark", false),
            ))
        }
    }
    #[gpui::test]
    fn virtual_rows_match_header_width(cx: &mut gpui::TestAppContext) {
        let (_, cx) = cx.add_window_view(|_, _| Alignment);
        cx.update(|w, cx| w.draw(cx).clear(cx));
        assert_eq!(cx.debug_bounds("file").unwrap().size.width, px(WIDTH));
        let header = cx.debug_bounds("header").unwrap();
        assert_eq!(cx.debug_bounds("file").unwrap().origin.y, header.bottom());
        assert_eq!(
            cx.debug_bounds("file-type").unwrap().size.width,
            px(METADATA_WIDTH)
        );
        assert_eq!(
            cx.debug_bounds("file-type").unwrap().origin.x,
            cx.debug_bounds("header-type").unwrap().origin.x
        );
    }
}
