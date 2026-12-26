use super::*;
use profile::{ViewFile, ViewState, Viewport};

// Match the renderer's createSavedViewport debounce.
const SCROLL_SAVE_DELAY: Duration = Duration::from_millis(250);

#[derive(Default)]
pub(crate) struct Views {
    file: Option<Arc<ViewFile>>,
    state: ViewState,
    revision: u64,
    columns: Option<[bool; COLUMNS.len()]>,
    pending: Option<Task<()>>,
}

impl BrowserState {
    pub(super) fn table_scroll(&self) -> &gpui::UniformListScrollHandle {
        if !self.has_listing || !self.listing.query.is_empty() || self.listing.show_folders {
            &self.temporary_scroll
        } else {
            &self.scroll
        }
    }

    fn scroll_top(&self) -> f32 {
        let scroll = self.scroll.0.borrow();
        let handle = &scroll.base_handle;
        let top = (-handle.offset().y).max(px(0.));
        if scroll.last_item_size.is_some() {
            top.min(handle.max_offset().y).into()
        } else {
            top.into()
        }
    }

    fn remember_directory(&self, saved: &mut Option<Viewport>) -> bool {
        let Some(scope) = &self.scope else {
            return false;
        };
        if !self.has_listing {
            return false;
        }
        let remote = string(&self.dir["remote"]);
        let path = string(&self.dir["path"]);
        let top = self.scroll_top();
        if let Some(previous) = saved
            && previous.scope == *scope
            && previous.remote == remote
            && previous.path == path
        {
            if previous.top == top {
                return false;
            }
            previous.top = top;
        } else {
            *saved = Some(Viewport {
                scope: scope.clone(),
                remote: remote.into(),
                path: path.into(),
                top,
            });
        }
        true
    }
}

impl Desktop {
    pub(crate) fn restore_views(&mut self, file: ViewFile) {
        let state = file.load();
        self.page = PAGES
            .into_iter()
            .find(|p| *p == state.page)
            .unwrap_or(PAGES[0]);
        self.view["guideDismissed"] = json!(state.guide_dismissed);
        let columns = state.columns.as_ref().and_then(|names| {
            let mut columns = [false; COLUMNS.len()];
            columns[0] = true;
            for name in names {
                columns[COLUMNS.iter().position(|(key, _)| key == name)?] = true;
            }
            Some(columns)
        });
        self.browser_state.listing.columns = columns;
        self.views = Views {
            file: Some(Arc::new(file)),
            state,
            columns,
            ..Default::default()
        };
    }

    pub(super) fn restore_browser_location(&mut self) {
        let browser = &mut self.browser_state;
        if !browser.dir.is_null() {
            return;
        }
        let Some(saved) = &self.views.state.viewport else {
            return;
        };
        let Some(scope) = &browser.scope else { return };
        let platform = &self.data["daemon"]["hostPlatform"];
        let windows = platform.is_null() || platform == "win32";
        if !saved.valid_for(scope, windows)
            || !list(&self.data["remotes"])
                .iter()
                .any(|r| r["name"] == saved.remote)
        {
            return;
        }
        browser.open_directory(json!({"remote":saved.remote, "path":saved.path}));
        browser
            .scroll
            .0
            .borrow()
            .base_handle
            .set_offset(gpui::point(px(0.), -px(saved.top)));
    }

    fn capture_views(&mut self) -> bool {
        let views = &mut self.views;
        let state = &mut views.state;
        let dismissed = self.view["guideDismissed"] == true;
        let mut changed = false;
        if state.page != self.page || state.guide_dismissed != dismissed {
            state.page = self.page.into();
            state.guide_dismissed = dismissed;
            changed = true;
        }
        if views.columns != self.browser_state.listing.columns {
            views.columns = self.browser_state.listing.columns;
            state.columns = views.columns.map(|columns| {
                COLUMNS
                    .iter()
                    .enumerate()
                    .skip(1)
                    .filter(|(i, _)| columns[*i])
                    .map(|(_, (key, _))| (*key).into())
                    .collect()
            });
            changed = true;
        }
        if self.page == "Browser" && self.data["daemon"]["state"] == "running" {
            changed |= self.browser_state.remember_directory(&mut state.viewport);
        }
        if changed {
            views.revision += 1;
        }
        changed
    }

    pub(crate) fn remember_views(&mut self, cx: &mut Context<Self>) {
        let Some(file) = self.views.file.clone() else {
            return;
        };
        if !self.capture_views() {
            return;
        }
        let views = &mut self.views;
        let state = views.state.clone();
        let revision = views.revision;
        let timer = cx.background_executor().timer(SCROLL_SAVE_DELAY);
        views.pending = Some(cx.background_executor().spawn(async move {
            timer.await;
            if let Err(e) = file.save(revision, &state) {
                log::warn!("Could not save view preferences. {e}");
            }
        }));
    }

    pub(crate) fn flush_views(&mut self) {
        if self.views.file.is_none() {
            return;
        }
        self.capture_views();
        let views = &mut self.views;
        views.pending.take();
        if let Some(file) = &views.file
            && let Err(e) = file.save(views.revision, &views.state)
        {
            log::warn!("Could not save view preferences. {e}");
        }
    }
}
