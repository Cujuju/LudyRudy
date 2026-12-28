use super::*;
use chrono::{DateTime, Local, NaiveTime};
use ludyrudy_core::updates::{self, Staged, Update};
use std::{
    sync::atomic::{AtomicU8, Ordering},
    time::Instant,
};

const STARTUP: Duration = Duration::from_secs(60);
const STABLE: Duration = Duration::from_secs(6 * 60 * 60);
const NIGHTLY: Duration = Duration::from_secs(30 * 60);

#[derive(Default)]
enum State {
    #[default]
    Idle,
    Checking,
    Current(String),
    Available(Update),
    Downloading(String, Arc<AtomicU8>),
    Ready(String, Box<Staged>),
    Failed(String),
}

pub(super) struct Updater {
    state: State,
    next_check: Instant,
    install_at: Option<DateTime<Local>>,
    task: Option<Task<()>>,
    announced: Option<String>,
}

impl Default for Updater {
    fn default() -> Self {
        Self {
            state: State::Idle,
            next_check: Instant::now() + STARTUP,
            install_at: None,
            task: None,
            announced: None,
        }
    }
}
impl Updater {
    pub fn take_ready(&mut self) -> Option<Staged> {
        self.install_at = None;
        match std::mem::take(&mut self.state) {
            State::Ready(_, update) => Some(*update),
            _ => None,
        }
    }
}

fn time(minute: u64) -> String {
    format!("{:02}:{:02}", minute / 60, minute % 60)
}
fn minute(input: &str) -> Option<u32> {
    let t = NaiveTime::parse_from_str(input, "%H:%M").ok()?;
    Some(chrono::Timelike::num_seconds_from_midnight(&t) / 60)
}
fn scheduled(now: DateTime<Local>, minute: u64) -> Option<DateTime<Local>> {
    let date = now.date_naive();
    let wall = date.and_hms_opt((minute / 60) as u32, (minute % 60) as u32, 0)?;
    let target = if wall <= now.naive_local() {
        wall + chrono::Duration::days(1)
    } else {
        wall
    };
    // A skipped local time during spring forward uses the first valid minute.
    (0..=24 * 60)
        .filter_map(|offset| {
            (target + chrono::Duration::minutes(offset))
                .and_local_timezone(Local)
                .earliest()
        })
        .find(|t| *t > now)
}

impl Desktop {
    pub(super) fn install_failed(&mut self, error: &str, cx: &mut Context<Self>) {
        self.updates.state = State::Failed(error.to_owned());
        self.update_notice(notice::UpdateNotice::InstallFailed, cx);
    }

    fn can_update(&self) -> Result<(), String> {
        if self.demo {
            return Err("The demo does not check for app updates.".into());
        }
        if VERSION == "0.0.0" || cfg!(debug_assertions) {
            return Err("The development build does not install updates.".into());
        }
        updates::available()
    }
    pub fn tick_updates(&mut self, cx: &mut Context<Self>) {
        if self.quitting || self.demo {
            return;
        }
        if self.updates.install_at.is_some_and(|at| at <= Local::now()) {
            self.finish(true, true, cx);
            return;
        }
        match self.updates.state {
            State::Downloading(..) => {
                if self.page == "Settings" && self.section == "Updates" {
                    cx.notify()
                }
            }
            State::Ready(..) | State::Checking => {}
            _ if self.data["settings"]["updates"]["autoCheck"] == true
                && self.updates.next_check <= Instant::now()
                && self.can_update().is_ok() =>
            {
                self.check_updates(cx)
            }
            _ => {}
        }
    }
    pub fn update_preferences_changed(&mut self, prev: &Value, cx: &mut Context<Self>) {
        let cfg = &self.data["settings"]["updates"];
        if cfg["channel"] != prev["channel"] {
            self.updates = Updater::default();
            if self.can_update().is_ok() {
                self.check_updates(cx)
            }
        } else {
            if cfg["autoCheck"] != prev["autoCheck"] && cfg["autoCheck"] == true {
                self.updates.next_check = Instant::now() + STARTUP;
            }
            if cfg["autoInstall"] != prev["autoInstall"]
                || cfg["installMinute"] != prev["installMinute"]
            {
                self.apply_update_mode(cx)
            }
        }
    }
    fn apply_update_mode(&mut self, cx: &mut Context<Self>) {
        let cfg = &self.data["settings"]["updates"];
        let mode = string(&cfg["autoInstall"]);
        self.updates.install_at = None;
        match &self.updates.state {
            State::Available(_) if mode != "off" => self.download_update(cx),
            State::Ready(..) if mode == "now" => self.finish(true, true, cx),
            State::Ready(..) if mode == "scheduled" => {
                self.updates.install_at = scheduled(
                    Local::now(),
                    cfg["installMinute"].as_u64().unwrap_or_default(),
                )
            }
            _ => {}
        }
    }
    fn check_updates(&mut self, cx: &mut Context<Self>) {
        let nightly = self.data["settings"]["updates"]["channel"] == "nightly";
        self.updates.next_check = Instant::now() + if nightly { NIGHTLY } else { STABLE };
        self.updates.state = State::Checking;
        let work = tokio_bridge::spawn(cx, updates::check(VERSION, nightly));
        self.updates.task = Some(cx.spawn(async move |this, cx| {
            let result = work.await.map_err(|e| e.to_string()).and_then(|r| r);
            let _ = this.update(cx, |s, cx| {
                if s.quitting {
                    return;
                }
                s.updates.state = match result {
                    Ok(None) => {
                        State::Current(Local::now().format(crate::clock::time(false)).to_string())
                    }
                    Err(e) => State::Failed(e),
                    Ok(Some(update)) => {
                        let label = update.label();
                        if s.updates.announced.as_deref() != Some(&label) {
                            let cfg = &s.data["settings"]["updates"];
                            let action = match string(&cfg["autoInstall"]) {
                                "now" => "is downloading and installs when it is ready.".into(),
                                "scheduled" => format!(
                                    "is downloading and installs at {}.",
                                    time(cfg["installMinute"].as_u64().unwrap_or_default())
                                ),
                                "restart" => {
                                    "is downloading and installs the next time you quit.".into()
                                }
                                _ => "is ready to download in Settings → Updates.".into(),
                            };
                            s.update_notice(
                                notice::UpdateNotice::Available(format!(
                                    "LudyRudy {label} {action}"
                                )),
                                cx,
                            );
                            s.updates.announced = Some(label);
                        }
                        State::Available(update)
                    }
                };
                s.apply_update_mode(cx);
                cx.notify();
            });
        }));
        cx.notify();
    }
    fn download_update(&mut self, cx: &mut Context<Self>) {
        let State::Available(update) = &self.updates.state else {
            return;
        };
        let update = update.clone();
        let label = update.label();
        let percent = Arc::new(AtomicU8::new(0));
        self.updates.state = State::Downloading(label.clone(), percent.clone());
        let work = tokio_bridge::spawn(cx, async move {
            update
                .download(|p| percent.store(p, Ordering::Relaxed))
                .await
        });
        self.updates.task = Some(cx.spawn(async move |this, cx| {
            let result = work.await.map_err(|e| e.to_string()).and_then(|r| r);
            let _ = this.update(cx, |s, cx| {
                if s.quitting {
                    return;
                }
                s.updates.state = match result {
                    Ok(staged) => State::Ready(label, Box::new(staged)),
                    Err(e) => State::Failed(e),
                };
                s.apply_update_mode(cx);
                cx.notify();
            });
        }));
        cx.notify();
    }
}
mod view;

#[gpui::test]
fn installer_error_details_stay_in_settings(cx: &mut gpui::TestAppContext) {
    cx.update(|cx| notice::register(cx));
    let (desktop, ref mut cx) = cx.add_window_view(Desktop::fixture);
    desktop.update(cx, |s, cx| {
        s.data["settings"]["notifications"]["delivery"] = json!("system");
        let detail = "Cannot read the installer in the private profile";
        s.install_failed(detail, cx);
        assert!(matches!(&s.updates.state, State::Failed(message) if message == detail));
    });
    let notices = cx.platform().delivered_system_notifications();
    assert_eq!(notices.len(), 1);
    assert_eq!(notices[0].title, "Update failed");
    assert!(notices[0].body.contains("Settings"));
    assert!(!notices[0].body.contains("private profile"));
}

#[test]
fn scheduled_time_is_in_the_future() {
    let now = Local::now();
    let next = scheduled(now, 180).unwrap();
    assert!(next > now && next - now < chrono::Duration::hours(26));
    assert_eq!(minute("23:59"), Some(1439));
    assert_eq!(minute("24:00"), None);
    assert_eq!(minute("10:60"), None);
}
