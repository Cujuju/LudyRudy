use super::*;
use listing::Entries;
use std::time::Instant;

const FRESH: Duration = Duration::from_secs(60);
const QUOTA_FRESH: Duration = Duration::from_secs(5 * 60);
const PREFETCH_DELAY: Duration = Duration::from_millis(180);
const MAX_DIRECTORIES: usize = 200;
const MAX_ENTRIES: usize = 20_000;
const MAX_BYTES: usize = 8 * 1024 * 1024;
const ENTRY_OVERHEAD: usize = 128;
const UTF16_UNIT: usize = 2;

struct Folder {
    dir: Value,
    rows: Entries,
    fetched: Instant,
    bytes: usize,
}
#[derive(Default)]
pub(super) struct Cache {
    folders: VecDeque<Folder>,
    quotas: HashMap<String, (Instant, Value)>,
    positions: VecDeque<(Value, gpui::UniformListScrollHandle)>,
}

impl Cache {
    fn fresh(&self, dir: &Value) -> bool {
        self.folders
            .iter()
            .any(|f| f.dir == *dir && f.fetched.elapsed() < FRESH)
    }
    fn put(&mut self, dir: Value, rows: Entries) {
        self.folders.retain(|f| f.dir != dir);
        if rows.len() > MAX_ENTRIES {
            return;
        }
        let mut bytes = ENTRY_OVERHEAD * rows.len() + dir.to_string().len();
        for row in rows.iter() {
            for key in [
                "name",
                "path",
                "mimeType",
                "modTime",
                "id",
                "tier",
                "encrypted",
            ] {
                bytes += string(&row.data[key]).encode_utf16().count() * UTF16_UNIT;
            }
            if bytes > MAX_BYTES {
                return;
            }
        }
        self.folders.push_back(Folder {
            dir,
            rows,
            bytes,
            fetched: Instant::now(),
        });
        let mut entries = self.folders.iter().map(|f| f.rows.len()).sum::<usize>();
        let mut total = self.folders.iter().map(|f| f.bytes).sum::<usize>();
        while self.folders.len() > MAX_DIRECTORIES || entries > MAX_ENTRIES || total > MAX_BYTES {
            let Some(oldest) = self.folders.pop_front() else {
                break;
            };
            entries -= oldest.rows.len();
            total -= oldest.bytes;
        }
    }
    fn get(&mut self, dir: &Value) -> Option<(Entries, bool)> {
        let index = self.folders.iter().position(|row| row.dir == *dir)?;
        let folder = self.folders.remove(index)?;
        let hit = (folder.rows.clone(), folder.fetched.elapsed() < FRESH);
        self.folders.push_back(folder);
        Some(hit)
    }
    pub fn quota(&self, remote: &str) -> Option<Value> {
        self.quotas
            .get(remote)
            .filter(|(time, _)| time.elapsed() < QUOTA_FRESH)
            .map(|(_, quota)| quota.clone())
    }
    pub fn skip_quota(&mut self, remote: &str) {
        self.quotas.remove(remote);
    }
    fn remember_scroll(&mut self, dir: &Value, scroll: &gpui::UniformListScrollHandle) {
        self.positions.retain(|(key, _)| key != dir);
        self.positions.push_back((dir.clone(), scroll.clone()));
        if self.positions.len() > MAX_DIRECTORIES {
            self.positions.pop_front();
        }
    }
    fn scroll(&self, dir: &Value) -> gpui::UniformListScrollHandle {
        self.positions
            .iter()
            .find(|(key, _)| key == dir)
            .map(|(_, s)| s.clone())
            .unwrap_or_default()
    }
}

impl BrowserState {
    pub(super) fn remember_listing(&mut self, items: Value) {
        self.has_listing = true;
        self.listing.load(items);
        self.cache.put(self.dir.clone(), self.listing.all.clone());
    }
    pub(super) fn remember_quota(&mut self, quota: Value) {
        self.cache
            .quotas
            .insert(self.quota_remote.clone(), (Instant::now(), quota));
    }
    pub(super) fn visit(&mut self, dir: Value) {
        if self.has_listing {
            self.cache.remember_scroll(&self.dir, &self.scroll);
        }
        self.scroll = self.cache.scroll(&dir);
        self.temporary_scroll = Default::default();
        self.dir = dir;
        self.listing.selected = None;
        self.listing.query.clear();
        self.listing.show_folders = false;
        self.listing.page = 0;
        let cached = self.cache.get(&self.dir);
        self.has_listing = cached.is_some();
        let (rows, fresh) = cached.unwrap_or_default();
        self.listing.all = rows;
        self.listing.rebuild();
        self.loaded = fresh;
    }
    pub(super) fn invalidate(&mut self) {
        self.cache.folders.clear();
        self.cache.quotas.clear();
        self.quota_remote.clear();
        self.loaded = false;
    }
    pub(super) fn child(&self, entry: &Entry) -> Value {
        let mut dir = json!({"remote":self.dir["remote"],"path":entry.data["path"]});
        if !entry.data["id"].is_null() {
            dir["id"] = entry.data["id"].clone();
        }
        dir
    }
}

impl Desktop {
    pub(super) fn prefetch(&mut self, target: &Value, hovered: bool, cx: &mut Context<Self>) {
        self.tasks.remove("prefetch");
        if !hovered || self.pending.contains("browse") || self.browser_state.cache.fresh(target) {
            return;
        }
        let session = self.browser_state.session.clone();
        let engine = self.engine.clone();
        let dir = target.clone();
        let task = cx.spawn(async move |this, cx| {
            cx.background_executor().timer(PREFETCH_DELAY).await;
            let target = dir.clone();
            let Ok(work) = this.update(cx, |_, cx| {
                tokio_bridge::spawn(cx, async move {
                    let client = engine.lock().await.client()?;
                    ludyrudy_core::operations::browse(&client, &target)
                        .await
                        .ok()
                })
            }) else {
                return;
            };
            if let Ok(Some(Value::Array(rows))) = work.await {
                let _ = this.update(cx, |s, _| {
                    if s.browser_state.session == session && rows.len() <= MAX_ENTRIES {
                        let entries =
                            Rc::new(rows.into_iter().map(|v| Rc::new(Entry::new(v))).collect());
                        s.browser_state.cache.put(dir, entries);
                    }
                });
            }
        });
        self.tasks.insert("prefetch", task);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restores_scroll_by_path_and_evicts_the_least_recently_used_listing() {
        let mut state = BrowserState::default();
        let location = |i: usize| json!({"remote":"drive","path":i.to_string()});
        state.visit(location(0));
        state.scroll.scroll_to_item(12, gpui::ScrollStrategy::Top);
        state.remember_listing(json!([]));
        for i in 1..MAX_DIRECTORIES {
            state.visit(location(i));
            state.remember_listing(json!([]));
        }
        state.visit(location(0));
        assert_eq!(state.scroll.logical_scroll_top_index(), 12);
        state.visit(location(MAX_DIRECTORIES));
        state.remember_listing(json!([]));
        assert_eq!(state.cache.folders.len(), MAX_DIRECTORIES);
        assert!(state.cache.fresh(&location(0)));
        assert!(state.cache.get(&location(1)).is_none());
    }
    #[test]
    fn excessive_listings_do_not_displace_smaller_ones() {
        let mut cache = Cache::default();
        let dir = json!({"remote":"drive","path":""});
        cache.put(dir.clone(), Rc::new(vec![]));
        let entry = Rc::new(Entry::new(json!({"name":"a".repeat(256)})));
        for count in [MAX_ENTRIES + 1, MAX_ENTRIES] {
            let large = json!({"remote":"drive","path":"large"});
            cache.put(large.clone(), Rc::new(vec![entry.clone(); count]));
            assert!(cache.get(&large).is_none());
            assert!(cache.fresh(&dir));
        }
    }
    #[test]
    fn cache_is_id_scoped_and_refreshes_stale_previews() {
        let mut state = BrowserState::default();
        let dir = json!({"remote":"drive","path":"a","id":"1"});
        state.visit(dir.clone());
        state.remember_listing(json!([{"name":"photo.png"}]));
        state.visit(json!({"remote":"drive","path":"a","id":"2"}));
        assert!(state.listing.files.is_empty() && !state.loaded);
        state.visit(dir.clone());
        assert!(state.loaded);
        state.cache.folders[0].fetched -= FRESH;
        state.visit(dir.clone());
        assert!(!state.loaded);
        assert_eq!(state.listing.files.len(), 1);
        state.invalidate();
        state.visit(dir);
        assert!(state.listing.files.is_empty());
    }
}
