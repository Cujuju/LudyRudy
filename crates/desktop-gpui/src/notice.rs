use super::*;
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
        let available = supported();
        let mut section = self.preferences("Notifications");
        if available {
            section = section.child(self.options_row(
                "notifications",
                "delivery",
                "Delivery",
                &[
                    ("overlay", "In-app overlay"),
                    ("system", "System notification"),
                    ("both", "Both"),
                ],
                cx,
            ));
        } else {
            section = section
                .child(
                    row()
                        .justify_between()
                        .child("Delivery")
                        .child("System notification"),
                )
                .child(
                    div()
                        .text_color(self.theme.secondary)
                        .child("This desktop session supports system notifications."),
                );
        }
        if available && cfg["delivery"] != "system" {
            section = section
                .child(self.options_row(
                    "notifications",
                    "style",
                    "Overlay style",
                    &[("tray", "Tray"), ("console", "Console"), ("drip", "Drip")],
                    cx,
                ))
                .child(self.options_row(
                    "notifications",
                    "position",
                    "Overlay position",
                    &[
                        ("auto", "Auto"),
                        ("top-left", "Top left"),
                        ("top-center", "Top center"),
                        ("top-right", "Top right"),
                        ("bottom-left", "Bottom left"),
                        ("bottom-center", "Bottom center"),
                        ("bottom-right", "Bottom right"),
                    ],
                    cx,
                ));
            if cfg["style"] == "drip" {
                section =
                    section.child(self.setting("notifications", "dripLip", "Show drip handle", cx));
            }
        }
        section
            .child(self.setting("notifications", "daemonErrors", "Daemon error alerts", cx))
            .child(
                self.button("notify", "Send test notice", false, cx, |s, cx| {
                    s.notices.update(cx, |overlay, cx| {
                        overlay.configure(&s.data["settings"]["notifications"], s.theme);
                        overlay.push(
                            "Preview",
                            "Test notification",
                            "Notifications are ready for drive and transfer updates.".into(),
                            Tone::Info,
                            cx,
                        );
                        overlay.refresh(cx);
                    });
                }),
            )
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
    remaining: Option<Duration>,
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
}

const SETTLE: Duration = Duration::from_secs(4);

pub(crate) struct Overlay {
    main: gpui::AnyWindowHandle,
    window: Option<(gpui::AnyWindowHandle, Bounds<gpui::Pixels>)>,
    opening: bool,
    theme: Theme,
    config: Value,
    items: VecDeque<Item>,
    next: usize,
    timer: Option<Task<()>>,
    tick: Instant,
    paused: bool,
    settle: Option<Duration>,
    top: bool,
}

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
            next: 0,
            timer: None,
            tick: cx.background_executor().now(),
            paused: false,
            settle: None,
            top: false,
        }
    }
    fn configure(&mut self, cfg: &Value, theme: Theme) {
        self.theme = theme;
        self.config = cfg.clone();
        if !supported() {
            self.config["delivery"] = json!("system")
        }
        if self.config["delivery"] == "system" {
            self.items.clear();
        }
        self.trim();
    }
    fn trim(&mut self) {
        let max = self.config["maxKept"].as_u64().unwrap_or(8) as usize;
        self.items.drain(..self.items.len().saturating_sub(max));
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
        let duration = self.config["durationMs"].as_u64().unwrap_or(6000);
        let item = Item {
            id: self.next,
            tag,
            title,
            body,
            tone,
            time: chrono::Local::now()
                .format(crate::clock::time(true))
                .to_string(),
            remaining: (tone != Tone::Error && duration > 0)
                .then(|| Duration::from_millis(duration)),
        };
        if self.config["delivery"] != "overlay" {
            item.system(cx)
        }
        if self.config["delivery"] != "system" {
            self.items.push_back(item);
            self.trim();
            self.settle = Some(SETTLE);
        }
    }
    fn advance(&mut self, now: Instant) {
        let elapsed = now.saturating_duration_since(self.tick);
        self.tick = now;
        if self.paused {
            return;
        }
        self.items.retain_mut(|n| match &mut n.remaining {
            None => true,
            Some(time) => {
                *time = time.saturating_sub(elapsed);
                !time.is_zero()
            }
        });
        self.settle = self
            .settle
            .and_then(|t| t.checked_sub(elapsed))
            .filter(|d| !d.is_zero());
    }
    fn refresh(&mut self, cx: &mut Context<Self>) {
        self.advance(cx.background_executor().now());
        if self.items.is_empty() {
            self.paused = false;
            self.settle = None;
        }
        let delay = self
            .items
            .iter()
            .filter_map(|item| item.remaining)
            .chain(self.settle.filter(|_| self.config["style"] == "drip"))
            .min();
        self.timer = delay.filter(|_| !self.paused).map(|delay| {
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
