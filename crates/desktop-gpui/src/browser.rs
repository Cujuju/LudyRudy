use super::*;
use crate::storage::controls::*;
use listing::{COLUMNS, Entry, Listing};
use std::rc::Rc;

mod cache;
mod chrome;
mod details;
mod files;
mod grid;
mod listing;
mod state;
mod table;
mod viewport;
pub(crate) use viewport::Views;
#[cfg(test)]
mod tests;

const GRID_PAGE: usize = 24;
const FOLDER_LIMIT: usize = 4;

#[derive(Default)]
pub(crate) struct BrowserState {
    cache: cache::Cache,
    scroll: gpui::UniformListScrollHandle,
    temporary_scroll: gpui::UniformListScrollHandle,
    scope: Option<String>,
    has_listing: bool,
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
    pub(crate) fn browser_ready(&self) -> bool {
        self.browser_state.has_listing && !self.pending.contains("browse")
    }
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
    fn reset_filter(&mut self) {
        self.fields.remove("filter");
        self.editors.get_mut().remove("filter");
    }
    fn change_dir(&mut self, dir: Value) {
        self.stop_browser_reads();
        self.browser_state.open_directory(dir);
        self.reset_filter();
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
    pub(crate) fn browser(&self, cx: &mut Context<Self>) -> AnyElement {
        let b = &self.browser_state;
        let remote = list(&self.data["remotes"])
            .iter()
            .find(|r| r["name"] == b.dir["remote"]);
        let mut header = row().flex_wrap().child(title("Browser").mr_auto());
        let Some(remote) = remote.filter(|_| self.data["daemon"]["state"] == "running") else {
            return col()
                .child(header)
                .child(self.muted("Connect to rclone and add a remote to browse files."))
                .into_any_element();
        };
        let managed = self.data["daemon"]["mode"] == "managed";
        let refresh = self.theme.quiet();
        header = header
            .child(
                self.bare_button("refresh-files", "Refresh", refresh, cx, |s, cx| {
                    s.browser_state
                        .cache
                        .skip_quota(&s.browser_state.quota_remote);
                    s.browser_state.quota_remote.clear();
                    s.reload_browser(cx);
                })
                .h(px(32.))
                .px_3()
                .child(refresh.icon("refresh-cw", 15.)),
            )
            .child(self.icon_button(
                "new-folder",
                "folder-plus",
                "New folder",
                false,
                cx,
                |s, _| {
                    let path = string(&s.browser_state.dir["path"]);
                    let initial = if path.is_empty() {
                        String::new()
                    } else {
                        format!("{path}/")
                    };
                    s.edit_panel("mkdir", json!({"base":s.browser_state.dir,"path":initial}));
                },
            ))
            .child(
                self.button_when(managed, "upload", "Upload files", true, cx, |s, cx| {
                    s.upload(cx)
                })
                .flex_row_reverse()
                .child(icon("upload", 14., self.theme.on_accent)),
            );
        let encrypted = remote["isCrypt"] == true;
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
            .child(
                div()
                    .ml_1()
                    .border_l_1()
                    .border_color(self.theme.border)
                    .pl_3()
                    .child(format!(
                        "{count} {}",
                        if count == 1 { "item" } else { "items" }
                    )),
            )
            .child(div().ml_auto().child(self.browser_quota()));
        let mut pane = col()
            .flex_1()
            .min_w_0()
            .h_full()
            .gap_0()
            .child(header)
            .child(self.browser_toolbar(string(&remote["type"]), cx))
            .when(self.show_drive_tip(remote), |p| p.child(self.drive_tip(cx)));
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
        let side_by_side = !self.stack_inspector() && b.listing.current().is_some();
        let mut page = row()
            .id("browser-page")
            .gap_3()
            .when(side_by_side, |d| {
                d.flex_1()
                    .min_h_0()
                    .my(px(-frame::PAGE_MARGIN))
                    .mr(px(-frame::PAGE_MARGIN))
            })
            .when(!side_by_side, |d| d.size_full())
            .when(self.stack_inspector(), |d| d.flex_col().items_start())
            .child(
                pane.when(side_by_side, |p| p.py(px(frame::PAGE_MARGIN)))
                    .when(self.stack_inspector(), |d| {
                        d.flex_none().w_full().min_h(px(520.))
                    })
                    .child(footer),
            );
        if let Some(entry) = b.listing.current() {
            page = page.child(self.file_details(entry, managed, cx));
        }
        if self.stack_inspector() {
            self.scroll(page).into_any_element()
        } else {
            page.into_any_element()
        }
    }
}
