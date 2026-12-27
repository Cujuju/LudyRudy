use super::*;
#[cfg(windows)]
mod pointer;
mod popup;
#[cfg(test)]
mod tests;
mod view;
use ludyrudy_core::operations::Event;
use std::time::Instant;

pub fn register(cx: &App) {
    cx.set_app_identity(
        platform::APP_ID,
        if cfg!(debug_assertions) {
            "LudyRudy Dev"
        } else {
            "LudyRudy"
        },
    );
}

pub(super) enum UpdateNotice {
    Available(String),
    InstallFailed,
}

impl Desktop {
    pub(super) fn update_notice(&self, notice: UpdateNotice, cx: &mut Context<Self>) {
        let (title, body, tone) = match notice {
            UpdateNotice::Available(body) => ("Update available", body, Tone::Info),
            UpdateNotice::InstallFailed => (
                "Update failed",
                "LudyRudy is still open. See Settings → Updates for details.".into(),
                Tone::Error,
            ),
        };
        self.notices.update(cx, |overlay, cx| {
            overlay.configure(&self.data["settings"]["notifications"], self.theme);
            overlay.push("UPDATE", title, body, tone, cx);
            overlay.refresh(cx);
        });
    }
    pub(crate) fn notification_settings(&self, cx: &mut Context<Self>) -> Div {
        let cfg = &self.data["settings"]["notifications"];
        let mut rows = Vec::new();
        if supported() {
            let options = [
                ("overlay", "In-app overlay"),
                ("system", "System notification"),
                ("both", "Both"),
            ];
            rows.push(self.setting_select("notifications", "delivery", "Delivery", &options, cx));
        } else {
            rows.push(
                self.setting_row("Delivery", "System notification")
                    .into_any_element(),
            );
            rows.push(
                self.secondary("This desktop session supports system notifications.")
                    .into_any_element(),
            );
        }
        if supported() && cfg["delivery"] != "system" {
            let styles = [("tray", "Tray"), ("console", "Console"), ("drip", "Drip")];
            let positions = [
                ("auto", "Auto"),
                ("top-left", "Top left"),
                ("top-center", "Top center"),
                ("top-right", "Top right"),
                ("bottom-left", "Bottom left"),
                ("bottom-center", "Bottom center"),
                ("bottom-right", "Bottom right"),
            ];
            rows.push(self.setting_select("notifications", "style", "Overlay style", &styles, cx));
            rows.push(self.setting_select(
                "notifications",
                "position",
                "Overlay position",
                &positions,
                cx,
            ));
            if cfg["style"] == "drip" {
                rows.push(self.setting("notifications", "dripLip", "Show drip handle", cx));
            }
        }
        rows.push(self.setting("notifications", "daemonErrors", "Daemon error alerts", cx));
        let test = self.button("notify", "Send test notice", false, cx, |s, cx| {
            s.preview_notice(cx)
        });
        rows.push(row().justify_end().child(test).into_any_element());
        self.preferences("Notifications", None, rows)
    }
    pub(crate) fn preview_notice(&self, cx: &mut Context<Self>) {
        self.notices.update(cx, |overlay, cx| {
            overlay.configure(&self.data["settings"]["notifications"], self.theme);
            overlay.push(
                "Preview",
                "Test notification",
                "Notifications are ready for drive and transfer updates.".into(),
                Tone::Info,
                cx,
            );
            overlay.refresh(cx);
        });
    }
    #[cfg(feature = "captures")]
    pub(crate) fn notice_window(&self, cx: &App) -> Option<gpui::AnyWindowHandle> {
        self.notices.read(cx).window.map(|(window, _)| window)
    }
    pub(crate) fn deliver(&self, events: Vec<Event>, cx: &mut Context<Self>) {
        let settings = &self.data["settings"];
        let cfg = &settings["notifications"];
        let theme = Theme::resolve(string(&settings["general"]["theme"]), self.system_light);
        self.notices.update(cx, |s, cx| {
            if s.config == *cfg && s.theme.id == theme.id && events.is_empty() {
                return;
            }
            s.configure(cfg, theme);
            for event in events {
                let (tag, title, body, tone) = match event {
                    Event::MountReady(name) => ("MOUNT", "Mount ready", name, Tone::Ok),
                    Event::MountFailed(name) => ("MOUNT", "Mount failed", name, Tone::Error),
                    Event::JobCompleted(name) => ("JOB", "Job completed", name, Tone::Ok),
                    Event::JobFailed(name) => ("JOB", "Job failed", name, Tone::Error),
                    _ if cfg["daemonErrors"] != true => continue,
                    Event::DaemonExited => (
                        "DAEMON",
                        "rclone stopped unexpectedly",
                        "Restart the daemon to reconnect.".into(),
                        Tone::Error,
                    ),
                    Event::ConnectionFailed(reason) => {
                        ("DAEMON", "rclone connection failed", reason, Tone::Error)
                    }
                };
                s.push(tag, title, body, tone, cx);
            }
            s.refresh(cx);
        });
    }
}

fn supported() -> bool {
    !cfg!(target_os = "linux")
        || (std::env::var_os("WAYLAND_DISPLAY").is_none()
            && std::env::var("XDG_SESSION_TYPE").as_deref() != Ok("wayland"))
}

#[derive(Clone, Copy, PartialEq)]
enum Tone {
    Info,
    Ok,
    Error,
}

struct Item {
    id: usize,
    tag: &'static str,
    title: &'static str,
    body: String,
    tone: Tone,
    time: String,
    created: Instant,
    duration: Option<Duration>,
    remaining: Option<Duration>,
}

struct ExitingItem {
    item: Item,
    remaining: Duration,
}

impl Item {
    fn system(&self, cx: &App) {
        cx.show_system_notification(gpui::SystemNotification {
            tag: format!("ludyrudy-{}-{}", self.tag, self.id).into(),
            title: self.title.into(),
            body: self.body.clone().into(),
            actions: vec![],
        });
    }
    fn sticky(&self) -> bool {
        self.remaining.is_none()
    }
}

// Match @cujuju/electron-notices TopDrip settle and TrayDrip entry and exit fades.
const SETTLE: Duration = Duration::from_secs(4);
const ENTER_FADE: Duration = Duration::from_millis(250);
pub(super) const EXIT_FADE: Duration = Duration::from_millis(200);

pub(crate) struct Overlay {
    main: gpui::AnyWindowHandle,
    window: Option<(gpui::AnyWindowHandle, Bounds<gpui::Pixels>)>,
    opening: bool,
    theme: Theme,
    config: Value,
    items: VecDeque<Item>,
    exiting: Vec<ExitingItem>,
    tray_scroll: gpui::ScrollHandle,
    tray_revision: u64,
    measured_tray_height: Option<(u64, f32)>,
    next: usize,
    timer: Option<Task<()>>,
    tick: Instant,
    paused: bool,
    settle: Option<Duration>,
    top: bool,
    /// What takes clicks, in window coordinates, as of the last frame.
    targets: Targets,
    #[cfg(windows)]
    pointer: Option<Task<()>>,
}
type Targets = std::rc::Rc<std::cell::RefCell<Vec<Bounds<gpui::Pixels>>>>;

fn activate(main: gpui::AnyWindowHandle, updates: bool, cx: &mut App) {
    cx.defer(move |cx| {
        if let Some(handle) = main.downcast::<Desktop>() {
            let _ = handle.update(cx, |s, w, cx| {
                if updates {
                    s.navigate("Settings", cx);
                    s.section = "Updates";
                }
                platform::activate(w, cx);
            });
        }
    });
}

impl Overlay {
    pub fn new(main: gpui::AnyWindowHandle, cx: &mut Context<Self>) -> Self {
        cx.on_system_notification_response(move |response, cx| {
            activate(main, response.tag.starts_with("ludyrudy-UPDATE-"), cx)
        });
        let overlay = cx.weak_entity();
        cx.observe_displays(move |_, cx| {
            let _ = overlay.update(cx, |s, cx| s.refresh(cx));
        })
        .detach();
        Self {
            main,
            window: None,
            opening: false,
            theme: Theme::resolve("dark", false),
            config: Value::Null,
            items: VecDeque::new(),
            exiting: Vec::new(),
            tray_scroll: gpui::ScrollHandle::new(),
            tray_revision: 0,
            measured_tray_height: None,
            next: 0,
            timer: None,
            tick: cx.background_executor().now(),
            paused: false,
            settle: None,
            top: false,
            targets: Targets::default(),
            #[cfg(windows)]
            pointer: None,
        }
    }
    fn tray_exits_enabled(&self) -> bool {
        self.config["delivery"] != "system"
            && !matches!(string(&self.config["style"]), "console" | "drip")
    }
    fn bump_tray_layout(&mut self) {
        self.tray_revision = self.tray_revision.wrapping_add(1);
        self.measured_tray_height = None;
    }
    pub(super) fn record_tray_height(
        &mut self,
        revision: u64,
        height: f32,
        cx: &mut Context<Self>,
    ) {
        if revision != self.tray_revision || !height.is_finite() || height <= 0. {
            return;
        }
        if self
            .measured_tray_height
            .is_some_and(|(rev, prev)| rev == revision && (prev - height).abs() <= 1.)
        {
            return;
        }
        self.measured_tray_height = Some((revision, height));
        self.reposition(cx);
    }
    fn configure(&mut self, cfg: &Value, theme: Theme) {
        self.theme = theme;
        self.config = cfg.clone();
        if !supported() {
            self.config["delivery"] = json!("system")
        }
        if self.config["delivery"] == "system" {
            self.items.clear();
            self.exiting.clear();
        } else if !self.tray_exits_enabled() {
            self.exiting.clear();
        }
        self.trim();
        self.bump_tray_layout();
    }
    fn trim(&mut self) {
        // Match createNoticeQueue: past maxKept the oldest notice leaves, sticky or not.
        let max = self.config["maxKept"].as_u64().unwrap_or(8) as usize;
        self.items.drain(..self.items.len().saturating_sub(max));
    }
    pub(super) fn dismiss(&mut self, id: usize, cx: &mut Context<Self>) {
        if let Some(pos) = self.items.iter().position(|item| item.id == id) {
            let item = self.items.remove(pos).unwrap();
            if self.tray_exits_enabled() {
                self.exiting.push(ExitingItem {
                    item,
                    remaining: EXIT_FADE,
                });
            }
            self.bump_tray_layout();
            self.refresh(cx);
        }
    }
    pub(super) fn clear_all(&mut self, cx: &mut Context<Self>) {
        if self.tray_exits_enabled() {
            let hidden = self.items.len().saturating_sub(self.shown());
            for (idx, item) in self.items.drain(..).enumerate() {
                if idx >= hidden {
                    self.exiting.push(ExitingItem {
                        item,
                        remaining: EXIT_FADE,
                    });
                }
            }
        } else {
            self.items.clear();
        }
        self.bump_tray_layout();
        self.refresh(cx);
    }
    fn push(
        &mut self,
        tag: &'static str,
        title: &'static str,
        body: String,
        tone: Tone,
        cx: &mut Context<Self>,
    ) {
        self.advance(cx.background_executor().now());
        self.next += 1;
        let duration_ms = self.config["durationMs"].as_u64().unwrap_or(6000);
        let duration =
            (tone != Tone::Error && duration_ms > 0).then(|| Duration::from_millis(duration_ms));
        let item = Item {
            id: self.next,
            tag,
            title,
            body,
            tone,
            time: chrono::Local::now()
                .format(crate::clock::time(false))
                .to_string(),
            created: self.tick,
            duration,
            remaining: duration,
        };
        if self.config["delivery"] != "overlay" {
            item.system(cx)
        }
        if self.config["delivery"] != "system" {
            self.items.push_back(item);
            self.trim();
            self.settle = Some(SETTLE);
            self.bump_tray_layout();
            // An overflowing bottom stack shows its newest card. Top stacks are reversed.
            if self.top {
                self.tray_scroll.set_offset(Default::default())
            } else {
                self.tray_scroll.scroll_to_bottom()
            }
        }
    }
    fn advance(&mut self, now: Instant) {
        let elapsed = now.saturating_duration_since(self.tick);
        self.tick = now;
        // Exit animations keep running even while hovered, matching cards.css.
        let prev_exiting = self.exiting.len();
        self.exiting.retain_mut(|entry| {
            entry.remaining = entry.remaining.saturating_sub(elapsed);
            !entry.remaining.is_zero()
        });
        if self.exiting.len() != prev_exiting {
            self.bump_tray_layout();
        }
        if self.paused {
            return;
        }
        let tray_exits = self.tray_exits_enabled();
        let prev_items = self.items.len();
        let mut expired = Vec::new();
        let mut kept = VecDeque::with_capacity(prev_items);
        let hidden = prev_items.saturating_sub(self.shown());
        for (idx, mut item) in self.items.drain(..).enumerate() {
            let keep = match &mut item.remaining {
                None => true,
                Some(time) => {
                    *time = time.saturating_sub(elapsed);
                    !time.is_zero()
                }
            };
            if keep {
                kept.push_back(item);
            } else if tray_exits && idx >= hidden {
                expired.push(ExitingItem {
                    item,
                    remaining: EXIT_FADE,
                });
            }
        }
        let changed = kept.len() != prev_items || !expired.is_empty();
        self.items = kept;
        self.exiting.extend(expired);
        if changed {
            self.bump_tray_layout();
        }
        self.settle = self
            .settle
            .and_then(|t| t.checked_sub(elapsed))
            .filter(|d| !d.is_zero());
    }
    /// Hovering a notice holds every timer.
    fn hover(&mut self, hovered: bool, cx: &mut Context<Self>) {
        self.advance(cx.background_executor().now());
        self.paused = hovered;
        if !hovered && self.config["style"] == "drip" && self.settle.is_some() {
            self.settle = Some(SETTLE)
        }
        self.refresh(cx);
    }
    fn refresh(&mut self, cx: &mut Context<Self>) {
        self.advance(cx.background_executor().now());
        if self.items.is_empty() && self.exiting.is_empty() {
            self.paused = false;
            self.settle = None;
        }
        let active_delay = (!self.paused)
            .then(|| {
                self.items
                    .iter()
                    .filter_map(|item| item.remaining)
                    .chain(self.settle.filter(|_| self.config["style"] == "drip"))
                    .min()
            })
            .flatten();
        let exit_delay = self.exiting.iter().map(|entry| entry.remaining).min();
        let delay = match (active_delay, exit_delay) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        self.timer = delay.map(|delay| {
            let timer = cx.background_executor().timer(delay);
            cx.spawn(async move |this, cx| {
                timer.await;
                let _ = this.update(cx, |s, cx| s.refresh(cx));
            })
        });
        cx.notify();
        let overlay = cx.weak_entity();
        cx.defer(move |cx| {
            let _ = overlay.update(cx, |s, cx| s.reposition(cx));
        });
    }
}
