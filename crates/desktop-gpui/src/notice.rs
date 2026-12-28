use super::*;
#[cfg(any(windows, target_os = "macos"))]
mod pointer;
mod popup;
#[cfg(target_os = "linux")]
mod shape;
#[cfg(target_os = "macos")]
pub(crate) mod smoke;
#[cfg(test)]
mod tests;
mod view;
use cujuju_ui::notices::{self, Config, Delivery, Drip, Input, Item, Queue, Style, Withdraw};
use ludyrudy_core::operations::Event;
use std::time::SystemTime;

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
            overlay.configure(&self.data["settings"]["notifications"], self.theme, cx);
            overlay.push("UPDATE", title, body, tone, cx);
            overlay.refresh(cx);
        });
    }
    pub(crate) fn notification_settings(&self, cx: &mut Context<Self>) -> Div {
        let cfg = &self.data["settings"]["notifications"];
        let mut rows = Vec::new();
        if supported(cx) {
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
        if supported(cx) && cfg["delivery"] != "system" {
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
            overlay.configure(&self.data["settings"]["notifications"], self.theme, cx);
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
            s.configure(cfg, theme, cx);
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

#[cfg(target_os = "linux")]
fn supported(cx: &App) -> bool {
    match cx.compositor_name() {
        // GPUI's test platform has no compositor or native input region.
        "" => true,
        "X11" => {
            std::env::var_os("WAYLAND_DISPLAY").is_none()
                && std::env::var("XDG_SESSION_TYPE").as_deref() != Ok("wayland")
                && shape::connection().is_some()
        }
        _ => false,
    }
}

#[cfg(not(target_os = "linux"))]
fn supported(_: &App) -> bool {
    true
}

#[derive(Clone, Copy, PartialEq)]
enum Tone {
    Info,
    Ok,
    Error,
}

fn system(notice: &notices::Notice, cx: &App) {
    let input = &notice.input;
    let tag = input.tag.as_deref().unwrap_or_default();
    cx.show_system_notification(gpui::SystemNotification {
        tag: format!("ludyrudy-{tag}-{}", notice.id).into(),
        title: input.title.clone().into(),
        body: input.body.clone().into(),
        actions: vec![],
    });
}

pub(crate) struct Overlay {
    main: gpui::AnyWindowHandle,
    window: Option<(gpui::AnyWindowHandle, Bounds<gpui::Pixels>)>,
    opening: bool,
    theme: Theme,
    config: Value,
    queue: Queue,
    tray_scroll: gpui::ScrollHandle,
    tray_revision: u64,
    measured_tray_height: Option<(u64, f32)>,
    timer: Option<Task<()>>,
    top: bool,
    /// What takes clicks, in window coordinates, as of the last frame.
    targets: Targets,
    #[cfg(any(windows, target_os = "macos"))]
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
            queue: Queue::default(),
            tray_scroll: gpui::ScrollHandle::new(),
            tray_revision: 0,
            measured_tray_height: None,
            timer: None,
            top: false,
            targets: Targets::default(),
            #[cfg(any(windows, target_os = "macos"))]
            pointer: None,
        }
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
    fn queue_mut(&mut self, cx: &App) -> &mut Queue {
        self.queue.prefer_reduced_motion(cx.reduce_motion());
        &mut self.queue
    }
    fn configure(&mut self, cfg: &Value, theme: Theme, cx: &App) {
        self.bump_tray_layout();
        self.theme = theme;
        self.config = cfg.clone();
        let defaults = Config::default();
        let delivery = match string(&cfg["delivery"]) {
            _ if !supported(cx) => Delivery::System,
            "system" => Delivery::System,
            "both" => Delivery::Both,
            _ => Delivery::Overlay,
        };
        let style = match string(&cfg["style"]) {
            "drip" => Style::Top,
            "console" => Style::Console,
            _ => Style::Tray,
        };
        let count = |key: &str, default: usize| cfg[key].as_u64().map_or(default, |n| n as usize);
        self.queue_mut(cx).configure(
            Config {
                delivery,
                style,
                duration: cfg["durationMs"]
                    .as_u64()
                    .map(Duration::from_millis)
                    .unwrap_or(defaults.duration),
                max_kept: count("maxKept", defaults.max_kept),
                tray_visible: count("trayVisible", defaults.tray_visible),
                console_lines: count("consoleLines", defaults.console_lines),
                lip: cfg["dripLip"] == true,
                ..defaults
            },
            cx.background_executor().now(),
        );
    }
    fn live(&self) -> impl DoubleEndedIterator<Item = &Item> {
        self.queue.items().iter().filter(|i| i.leaving.is_none())
    }
    fn dismiss(&mut self, id: u64, cx: &mut Context<Self>) {
        self.queue_mut(cx)
            .withdraw(Withdraw::Id(id), cx.background_executor().now());
        self.refresh(cx);
    }
    fn clear_all(&mut self, cx: &mut Context<Self>) {
        self.queue_mut(cx).clear(cx.background_executor().now());
        self.refresh(cx);
    }
    fn push(&mut self, tag: &str, title: &str, body: String, tone: Tone, cx: &mut Context<Self>) {
        let now = cx.background_executor().now();
        let input = Input {
            tag: Some(tag.into()),
            title: title.into(),
            body,
            tone: match tone {
                Tone::Info => "info",
                Tone::Ok => "ok",
                Tone::Error => "error",
            }
            .into(),
            duration: (tone == Tone::Error).then_some(Duration::ZERO),
            ..Default::default()
        };
        let receipt = self.queue_mut(cx).show(input, None, now, SystemTime::now());
        // Electron starts every timer at enqueue, including cards hidden by the visible limit.
        self.queue.painted(receipt.id, now);
        self.bump_tray_layout();
        if self.top {
            self.tray_scroll.set_offset(Default::default())
        } else {
            self.tray_scroll.scroll_to_bottom()
        }
    }
    fn hover(&mut self, hovered: bool, cx: &mut Context<Self>) {
        self.queue_mut(cx)
            .pause(hovered, cx.background_executor().now());
        self.refresh(cx);
    }
    fn refresh(&mut self, cx: &mut Context<Self>) {
        let delay = self.queue_mut(cx).advance(cx.background_executor().now());
        let mut removed = false;
        for event in self.queue.events() {
            match event {
                notices::Event::System(n) => system(&n, cx),
                notices::Event::Open(n) => {
                    activate(self.main, n.input.tag.as_deref() == Some("UPDATE"), cx)
                }
                notices::Event::Close(_) => removed = true,
                _ => {}
            }
        }
        if removed {
            self.bump_tray_layout();
        }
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
