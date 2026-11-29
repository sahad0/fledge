import { Menu, type MenuItemConstructorOptions } from "electron";

/**
 * A small menu. macOS needs the app and Edit menus for its standard shortcuts (copy, paste,
 * quit); on Windows and Linux the bar stays hidden until Alt is pressed.
 */
export function installMenu(options: { readonly developer: boolean }): void {
  const view: MenuItemConstructorOptions[] = [
    { role: "reload" },
    { type: "separator" },
    { role: "resetZoom" },
    { role: "zoomIn" },
    { role: "zoomOut" },
    { type: "separator" },
    { role: "togglefullscreen" },
    ...(options.developer ? [{ type: "separator" } as const, { role: "toggleDevTools" } as const] : []),
  ];
  const template: MenuItemConstructorOptions[] =
    process.platform === "darwin"
      ? [
          { role: "appMenu" },
          { role: "editMenu" },
          { label: "View", submenu: view },
          { role: "windowMenu" },
        ]
      : [
          { label: "File", submenu: [{ role: "quit" }] },
          { role: "editMenu" },
          { label: "View", submenu: view },
        ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
