use super::*;

impl Desktop {
    fn file_property(
        &self,
        glyph: &str,
        label: &'static str,
        value: impl Into<SharedString>,
    ) -> Div {
        row()
            .justify_between()
            .child(
                row()
                    .child(icon(glyph, 14., self.theme.secondary))
                    .child(self.muted(label)),
            )
            .child(div().text_right().min_w_0().child(value.into()))
    }
    pub(super) fn file_details(
        &self,
        entry: &Rc<Entry>,
        managed: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let t = self.theme;
        let data = &entry.data;
        let name = text(&data["name"]);
        let dir = &self.browser_state.dir;
        let mut reference = json!({"parent":dir,"name":name});
        if !data["id"].is_null() {
            reference["id"] = data["id"].clone();
        }
        let stacked = self.stack_inspector();
        let mut actions = row()
            .debug_selector(|| "file-actions".into())
            .when(stacked, |d| d.flex_1());
        if entry.folder {
            let entry = entry.clone();
            actions = actions.child(
                self.icon_button("open", "folder-open", "Open", true, cx, move |s, _| {
                    s.enter_folder(&entry)
                })
                .flex_1(),
            );
        } else {
            let file = reference.clone();
            actions = actions.child(
                self.icon_button(
                    "download",
                    "download",
                    "Download",
                    true,
                    cx,
                    move |s, cx| s.download(file.clone(), cx),
                )
                .flex_1()
                .when(!managed, |b| {
                    b.opacity(0.55).tab_stop(false).cursor_default()
                }),
            );
        }
        let (rename, delete) = (t.icon_tint(), t.danger_tint());
        let draft = json!({"base":reference,"path":data["path"]});
        let method = if entry.folder {
            "moveDirectory"
        } else {
            "moveFile"
        };
        let question = if entry.folder {
            format!("Delete {name} and everything inside it?")
        } else {
            format!("Delete {name}?")
        };
        actions = actions
            .child(
                self.bare_button("rename", "Rename or move", rename, cx, move |s, _| {
                    s.edit_panel(method, draft.clone())
                })
                .size(px(32.))
                .bg(t.raised)
                .border_color(t.border)
                .child(rename.icon("pencil", 15.)),
            )
            .child(
                self.bare_button(
                    "delete-entry",
                    "Delete",
                    delete,
                    cx,
                    crate::storage::controls::confirm(
                        "",
                        question,
                        if entry.folder { "purge" } else { "deleteFile" },
                        json!([reference]),
                    ),
                )
                .size(px(32.))
                .bg(t.raised)
                .border_color(t.border)
                .child(delete.icon("trash-2", 15.)),
            );
        let kind = list(&self.data["remotes"])
            .iter()
            .find(|r| r["name"] == dir["remote"])
            .map(|r| string(&r["type"]))
            .unwrap_or("unknown");
        let pdf = entry.kind == "PDF";
        let glow = hex(if pdf { t.red } else { t.accent });
        let opacity = if pdf { 0.16 } else { 0.14 };
        let center = if pdf { "50%" } else { "100%" };
        let gradient = art(
            format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" width="264" height="178"><defs>
          <radialGradient id="glow" cy="{center}" r="70.71%"><stop stop-color="{glow}" stop-opacity="{opacity}"/>
          <stop offset="1" stop-color="{glow}" stop-opacity="0"/></radialGradient></defs>
          <rect width="264" height="178" fill="url(#glow)"/></svg>"##
            ),
            264.,
            178.,
            self.scale,
        );
        let mut pane = self
            .sidebar_details("file-inspector")
            .debug_selector(|| "file-inspector".into())
            .when(!stacked, |d| {
                d.child(section_heading(
                    if entry.folder {
                        "FOLDER DETAILS"
                    } else {
                        "FILE DETAILS"
                    },
                    t.secondary,
                ))
                .child(
                    self.card()
                        .debug_selector(|| "file-preview".into())
                        .relative()
                        .overflow_hidden()
                        .when(pdf, |d| d.bg(t.sunken))
                        .h(px(178.))
                        .flex_none()
                        .items_center()
                        .justify_center()
                        .child(
                            gradient
                                .absolute()
                                .inset_0()
                                .size_full()
                                .object_fit(gpui::ObjectFit::Fill),
                        )
                        .child(entry.preview(t, listing::Preview::Inspector, self.scale)),
                )
            })
            .child(
                col()
                    .when(stacked, |d| d.flex_row().items_start())
                    .child(
                        col()
                            .debug_selector(|| "file-identity".into())
                            .when(stacked, |d| d.flex_1().min_w_0())
                            .gap_2()
                            .child(
                                bold(name)
                                    .text_size(px(19.))
                                    .line_height(px(28.))
                                    .font_weight(FontWeight::BOLD),
                            )
                            .child(
                                row().child(self.logo(kind, 16.)).child(
                                    self.muted(format!(
                                        "{}:{}",
                                        string(&dir["remote"]),
                                        string(&data["path"])
                                    ))
                                    .text_size(px(11.))
                                    .line_height(px(16.))
                                    .font_family(MONO)
                                    .min_w_0(),
                                ),
                            ),
                    )
                    .child(actions),
            )
            .child(
                bold("Information")
                    .text_size(px(15.))
                    .font_weight(FontWeight::BOLD)
                    .pt_4()
                    .border_t_1()
                    .border_color(t.border),
            )
            .child(self.file_property("file", "Kind", entry.kind));
        if !entry.folder {
            pane = pane.child(self.file_property("hard-drive", "Size", size(&data["size"])));
        }
        pane = pane.child(self.file_property("calendar", "Modified", time(&data["modTime"], true)));
        if !string(&data["mimeType"]).is_empty() {
            pane =
                pane.child(self.file_property("file-type", "MIME type", text(&data["mimeType"])));
        }
        if !string(&data["tier"]).is_empty() {
            pane = pane.child(self.property("Tier", text(&data["tier"])));
        }
        if !managed {
            pane = pane.child(
                row()
                    .w_full()
                    .min_w_0()
                    .child(icon("info", 16., t.secondary))
                    .child(
                        self.muted("Uploads and downloads require the managed daemon.")
                            .debug_selector(|| "transfer-note".into())
                            .min_w_0()
                            .flex_1()
                            .whitespace_normal()
                            .line_height(px(18.)),
                    )
                    .mt_auto()
                    .p_3()
                    .bg(t.background)
                    .border_1()
                    .border_color(t.border)
                    .rounded(px(10.)),
            );
        }
        self.inspector(pane)
    }
}
