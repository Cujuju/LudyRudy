use super::*;
use crate::storage::controls::*;
use listing::{COLUMNS, Entry, Listing};
use std::rc::Rc;

mod cache;
mod files;
mod grid;
mod listing;
mod state;
mod table;
#[cfg(test)]
mod tests;

const GRID_PAGE: usize = 24;
const FOLDER_LIMIT: usize = 4;

#[derive(Default)]
pub(crate) struct BrowserState {
    cache: cache::Cache,
    scroll: gpui::UniformListScrollHandle,
    dir: Value,
    trail: Vec<Value>,
    listing: Listing,
    session: Value,
    history_key: Value,
    quota_remote: String,
    filter: String,
    loaded: bool,
    upload: Value,
}

impl Desktop {
    pub(crate) fn browse_to(
        &mut self,
        remote: &str,
        path: &str,
        query: &str,
        cx: &mut Context<Self>,
    ) {
        self.navigate("Browser", cx);
        self.sync_browser_session();
        self.browser_state.trail.clear();
        self.change_dir(json!({"remote":remote,"path":path}));
        self.fields.insert("filter".into(), query.into());
    }
    fn change_dir(&mut self, dir: Value) {
        self.stop_browser_reads();
        self.browser_state.open_directory(dir);
        self.fields.remove("filter");
        self.view["dropdown"] = Value::Null;
        self.error = None;
    }
}

impl BrowserState {
    fn open_directory(&mut self, dir: Value) {
        let mut trail = Vec::new();
        let mut path = String::new();
        for part in string(&dir["path"]).split('/').filter(|p| !p.is_empty()) {
            if !path.is_empty() {
                path.push('/');
            }
            path.push_str(part);
            let mut crumb = json!({"path":path,"remote":dir["remote"]});
            if let Some(prev) = self
                .trail
                .get(trail.len())
                .filter(|prev| prev["path"] == path && prev["remote"] == dir["remote"])
            {
                crumb = prev.clone();
            }
            if dir["path"] == path {
                crumb = dir.clone();
            }
            trail.push(crumb);
        }
        self.trail = trail;
        self.visit(dir);
        self.filter.clear();
    }
}
impl Desktop {
    fn enter_folder(&mut self, entry: &Entry) {
        self.change_dir(self.browser_state.child(entry));
    }
    fn reload_browser(&mut self, cx: &mut Context<Self>) {
        self.browser_state.loaded = true;
        self.invoke("browse", json!([self.browser_state.dir]), cx);
    }
    fn browser_toolbar(&self, cx: &mut Context<Self>) -> Div {
        let b = &self.browser_state;
        let remote = text(&b.dir["remote"]);
        let mut crumbs = row().flex_1().flex_wrap().child(self.button(
            "remote-select",
            format!("{remote}  ▾"),
            false,
            cx,
            |s, _| {
                s.view["dropdown"] = if s.view["dropdown"] == "remotes" {
                    Value::Null
                } else {
                    json!("remotes")
                };
            },
        ));
        let root = json!({"remote":remote,"path":""});
        for (i, d) in std::iter::once(&root).chain(&b.trail).enumerate() {
            let crumb = d.clone();
            let label = if i == 0 {
                "Root"
            } else {
                string(&d["path"]).rsplit('/').next().unwrap_or_default()
            };
            crumbs = crumbs
                .child(icon("chevron-right", 13., self.theme.secondary))
                .child(
                    div()
                        .id(("crumb", i))
                        .cursor_pointer()
                        .text_color(if i == b.trail.len() {
                            self.theme.text
                        } else {
                            self.theme.accent_light
                        })
                        .child(label.to_owned())
                        .on_click(cx.listener(move |s, _, _, cx| {
                            s.change_dir(crumb.clone());
                            cx.notify();
                        })),
                );
        }
        let tools = row()
            .flex_wrap()
            .child(crumbs)
            .child(
                div()
                    .w(px(184.))
                    .child(self.field("filter", "Filter filenames", false, cx)),
            );
        let mut modes = self.segments();
        for (id, grid) in [("list", false), ("grid-2x2", true)] {
            modes = modes.child(
                self.segment(id, "", grid == b.listing.grid, cx, move |s, _| {
                    let l = &mut s.browser_state.listing;
                    l.grid = grid;
                    l.selected = None;
                    l.page = 0;
                    l.show_folders = false;
                })
                .aria_label(if grid { "Grid view" } else { "List view" })
                .child(icon(
                    id,
                    16.,
                    if grid == b.listing.grid {
                        self.theme.accent_light
                    } else {
                        self.theme.text
                    },
                )),
            );
        }
        let mut body = col()
            .py_4()
            .border_b_1()
            .border_color(self.theme.border)
            .child(tools.child(modes));
        if self.view["dropdown"] == "remotes" {
            body = body.child(
                row()
                    .flex_wrap()
                    .children(
                        list(&self.data["remotes"])
                            .iter()
                            .enumerate()
                            .map(|(i, r)| {
                                let name = text(&r["name"]);
                                let label = if r["isCrypt"] == true {
                                    format!("{name} (encrypted)")
                                } else {
                                    name.clone()
                                };
                                self.button(
                                    format!("remote-{i}"),
                                    label,
                                    name == remote,
                                    cx,
                                    move |s, _| s.change_dir(json!({"remote":name,"path":""})),
                                )
                            }),
                    ),
            );
        }
        body
    }
    pub(crate) fn browser(&self, cx: &mut Context<Self>) -> AnyElement {
        let b = &self.browser_state;
        let remote = list(&self.data["remotes"])
            .iter()
            .find(|r| r["name"] == b.dir["remote"]);
        let mut header = row().flex_wrap().child(title("Browser").mr_auto());
        if remote.is_none() || self.data["daemon"]["state"] != "running" {
            return col()
                .child(header)
                .child(self.muted("Connect to rclone and add a remote to browse files."))
                .into_any_element();
        }
        let managed = self.data["daemon"]["mode"] == "managed";
        header = header
            .child(
                self.button("refresh-files", "", false, cx, |s, cx| {
                    s.browser_state
                        .cache
                        .skip_quota(&s.browser_state.quota_remote);
                    s.browser_state.quota_remote.clear();
                    s.reload_browser(cx);
                })
                .aria_label("Refresh")
                .child(icon("refresh-cw", 15., self.theme.text)),
            )
            .child(self.button("new-folder", "New folder", false, cx, |s, _| {
                let path = string(&s.browser_state.dir["path"]);
                let initial = if path.is_empty() {
                    String::new()
                } else {
                    format!("{path}/")
                };
                s.edit_panel("mkdir", json!({"base":s.browser_state.dir,"path":initial}));
            }))
            .child(
                self.button("upload", "Upload files", true, cx, |s, cx| s.upload(cx))
                    .when(!managed, |b| b.opacity(0.55)),
            );
        let encrypted = remote.is_some_and(|r| r["isCrypt"] == true);
        let count = b.listing.visible.len();
        let footer = row()
            .border_t_1()
            .border_color(self.theme.border)
            .py_3()
            .text_color(self.theme.secondary)
            .child(icon("arrow-left-right", 14., self.theme.secondary))
            .child(if encrypted {
                "Encrypted"
            } else {
                "Direct remote"
            })
            .child(format!(
                "{count} {}",
                if count == 1 { "item" } else { "items" }
            ))
            .child(div().ml_auto().child(self.quota_summary()));
        let mut pane = col()
            .flex_1()
            .min_w_0()
            .h_full()
            .gap_0()
            .child(header)
            .child(self.browser_toolbar(cx));
        if b.listing.grid {
            pane = pane.child(self.grid(cx));
        } else {
            pane = pane.child(self.file_table(cx));
        }
        if count == 0 {
            pane = pane.child(
                self.muted(if self.pending.contains("browse") {
                    "Loading files…"
                } else if !b.listing.query.is_empty() {
                    "No matching files."
                } else {
                    "This folder is empty."
                })
                .my_4(),
            );
        }
        let mut page = row()
            .id("browser-page")
            .size_full()
            .when(self.stack_inspector(), |d| {
                d.flex_col().overflow_y_scroll().items_start()
            })
            .child(
                pane.when(self.stack_inspector(), |d| {
                    d.flex_none().w_full().min_h(px(520.))
                })
                .child(footer),
            );
        if let Some(entry) = b.listing.current() {
            page = page.child(self.file_details(entry, managed, cx));
        }
        page.into_any_element()
    }
}
