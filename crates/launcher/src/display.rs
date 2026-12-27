//! The speed of the display that shows a window.

use std::iter;

use tao::window::Window;
use windows_sys::Win32::Graphics::Gdi::{DEVMODEW, ENUM_CURRENT_SETTINGS, EnumDisplaySettingsW};

/// Pictures per second of the display that shows a window. `None` when Windows
/// does not know it.
pub(crate) fn refresh_rate(window: &Window) -> Option<u32> {
    let name = window.current_monitor()?.name()?;
    let name: Vec<u16> = name.encode_utf16().chain(iter::once(0)).collect();
    let mut mode = DEVMODEW {
        dmSize: u16::try_from(size_of::<DEVMODEW>()).ok()?,
        ..DEVMODEW::default()
    };
    #[expect(unsafe_code, reason = "the window library only lists all modes")]
    // SAFETY: The name ends with a zero, and the mode knows its own size.
    let found =
        unsafe { EnumDisplaySettingsW(name.as_ptr(), ENUM_CURRENT_SETTINGS, &raw mut mode) };
    // 0 and 1 stand for the default of the hardware.
    (found != 0 && mode.dmDisplayFrequency > 1).then_some(mode.dmDisplayFrequency)
}

/// Script that tells the viewer page this speed. Without the limits of the browser
/// the page cannot measure it.
pub(crate) fn display_script(refresh: Option<u32>) -> String {
    refresh.map_or_else(String::new, |rate| {
        format!("window.__display = {{ refresh: {rate} }};")
    })
}

#[cfg(test)]
mod tests {
    use super::display_script;

    #[test]
    fn the_viewer_learns_the_speed_of_the_display() {
        assert_eq!(
            display_script(Some(240)),
            "window.__display = { refresh: 240 };"
        );
        assert_eq!(display_script(None), "");
    }
}
