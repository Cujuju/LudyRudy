//! freedesktop StatusNotifierItem on the engine's Tokio runtime.
use super::*;
use ksni::{TrayMethods, menu::StandardItem};
use std::sync::Mutex;
use tokio::sync::watch;

static EVENTS: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());

fn enqueue(action: String) {
    EVENTS.lock().unwrap().push_back(action);
}

struct StatusIcon {
    icon: ksni::Icon,
    menu: Vec<(String, String, bool)>,
}

impl ksni::Tray for StatusIcon {
    fn id(&self) -> String {
        APP_ID.into()
    }
    fn title(&self) -> String {
        "LudyRudy".into()
    }
    fn activate(&mut self, _: i32, _: i32) {
        enqueue("open".into());
    }
    fn icon_pixmap(&self) -> Vec<ksni::Icon> {
        vec![self.icon.clone()]
    }
    fn tool_tip(&self) -> ksni::ToolTip {
        let status = self.menu.iter().find(|(id, _, _)| id == "status");
        ksni::ToolTip {
            title: self.title(),
            description: status
                .map(|(_, label, _)| label.clone())
                .unwrap_or_default(),
            ..Default::default()
        }
    }
    fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
        let mut menu = Vec::new();
        for (id, label, enabled) in &self.menu {
            if id == "restart" {
                menu.push(ksni::MenuItem::Separator);
            }
            let action = id.clone();
            menu.push(
                StandardItem {
                    label: label.replace('_', "__"),
                    enabled: *enabled,
                    activate: Box::new(move |_| enqueue(action.clone())),
                    ..Default::default()
                }
                .into(),
            );
        }
        menu
    }
}

pub struct Tray {
    updates: watch::Sender<Vec<(String, String, bool)>>,
}
impl Tray {
    pub fn new(cx: &App) -> Option<Self> {
        let mut rgba = tray_image(TRAY_WIDTH)?;
        let (width, height) = rgba.dimensions();
        // StatusNotifierItem stores each pixel in ARGB byte order.
        for pixel in rgba.pixels_mut() {
            pixel.0.rotate_right(1);
        }
        let icon = ksni::Icon {
            width: width as i32,
            height: height as i32,
            data: rgba.into_raw(),
        };
        let (updates, mut changes) = watch::channel(Vec::new());
        tokio_bridge::spawn(cx, async move {
            let tray = StatusIcon {
                icon,
                menu: Vec::new(),
            };
            let handle = match tray.spawn().await {
                Ok(handle) => handle,
                Err(error) => {
                    eprintln!("Could not start the system tray: {error}");
                    enqueue("tray-failed".into());
                    return;
                }
            };
            while changes.changed().await.is_ok() {
                let menu = changes.borrow_and_update().clone();
                if handle.update(move |tray| tray.menu = menu).await.is_none() {
                    enqueue("tray-failed".into());
                    break;
                }
            }
            handle.shutdown().await;
        })
        .detach();
        Some(Self { updates })
    }
    pub fn sync(&mut self, data: &Value) {
        let menu = items(data);
        if *self.updates.borrow() != menu {
            let _ = self.updates.send(menu);
        }
    }
    pub fn event() -> Option<String> {
        EVENTS.lock().unwrap().pop_front()
    }
}
