use super::*;
use tray_icon::{
    Icon, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent,
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem},
};

pub struct Tray {
    icon: TrayIcon,
    last: Vec<(String, String, bool)>,
}
impl Tray {
    pub fn new(_cx: &App) -> Option<Self> {
        let rgba = tray_image()?;
        let (width, height) = rgba.dimensions();
        let icon = Icon::from_rgba(rgba.into_raw(), width, height).ok()?;
        let icon = TrayIconBuilder::new()
            .with_tooltip("LudyRudy")
            .with_icon(icon)
            .with_menu_on_left_click(false)
            .with_menu(Box::new(Menu::new()))
            .build()
            .ok()?;
        Some(Self { icon, last: vec![] })
    }
    pub fn sync(&mut self, data: &Value) {
        let entries = items(data);
        if entries == self.last {
            return;
        }
        let menu = Menu::new();
        for (id, label, enabled) in &entries {
            if id == "restart" && menu.append(&PredefinedMenuItem::separator()).is_err() {
                return;
            }
            if menu
                .append(&MenuItem::with_id(
                    id.as_str(),
                    label.replace('&', "&&"),
                    *enabled,
                    None,
                ))
                .is_err()
            {
                return;
            }
        }
        let _ = self.icon.set_tooltip(Some(format!(
            "LudyRudy · rclone {}",
            string(&data["daemon"]["state"])
        )));
        self.icon.set_menu(Some(Box::new(menu)));
        self.last = entries;
    }
    pub fn event() -> Option<String> {
        if let Ok(e) = MenuEvent::receiver().try_recv() {
            return Some(e.id.0);
        }
        while let Ok(event) = TrayIconEvent::receiver().try_recv() {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: tray_icon::MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                return Some("open".into());
            }
        }
        None
    }
}
