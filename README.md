# Ultimate Snowflake Generator - Created by Kyle Russell

[![License: CC BY-NC 4.0](https://img.shields.io/badge/License-CC%20BY--NC%204.0-lightgrey.svg)](https://creativecommons.org/licenses/by-nc/4.0/)

## Download
- Web app (v1.2.2): [Open in your browser](https://kar883.github.io/Ultimate-Snowflake-Generator/)
- Windows installer: [Snowflake-Generator-Windows-Installer-1.2.2.exe](https://github.com/kar883/Ultimate-Snowflake-Generator/releases/download/v1.2.2/Snowflake-Generator-Windows-Installer-1.2.2.exe)
- Windows portable: [Snowflake-Generator-Windows-Portable-1.2.2.zip](https://github.com/kar883/Ultimate-Snowflake-Generator/releases/download/v1.2.2/Snowflake-Generator-Windows-Portable-1.2.2.zip)
- macOS installer: [Snowflake-Generator-macOS-Installer-1.2.2.dmg](https://github.com/kar883/Ultimate-Snowflake-Generator/releases/download/v1.2.2/Snowflake-Generator-macOS-Installer-1.2.2.dmg)
- macOS portable: [Snowflake-Generator-macOS-Portable-1.2.2.zip](https://github.com/kar883/Ultimate-Snowflake-Generator/releases/download/v1.2.2/Snowflake-Generator-macOS-Portable-1.2.2.zip)
- Linux portable: [Snowflake-Generator-Linux-Portable-1.2.2.AppImage](https://github.com/kar883/Ultimate-Snowflake-Generator/releases/download/v1.2.2/Snowflake-Generator-Linux-Portable-1.2.2.AppImage)
- Linux installer: [Snowflake-Generator-Linux-Installer-1.2.2.deb](https://github.com/kar883/Ultimate-Snowflake-Generator/releases/download/v1.2.2/Snowflake-Generator-Linux-Installer-1.2.2.deb)
- All release assets: [GitHub Releases](https://github.com/kar883/Ultimate-Snowflake-Generator/releases)

## Finished product examples

These proof-of-concept prints show assembled snowflakes created with the generator.

![Finished snowflake 1](Pictures/Snowflake%201.jpg)
![Finished snowflake 2](Pictures/Snowflake%202.jpg)
![Finished snowflake 3](Pictures/Snowflake%203.jpg)
![Finished snowflake 4](Pictures/Snowflake%204.jpg)

The web edition runs in your browser; your projects and preferences remain in that browser unless you export or share them. No account or app-hosted project storage is required.

### Windows security warning
The installer isn't code-signed, so Windows SmartScreen may show "Windows protected your PC" when you run it. This is expected for unsigned apps. To continue, click **More info**, then **Run anyway**. You can review the source code in this repository, or use the Windows ZIP version if you prefer not to run an installer.

Inspired by [Jexom's OpenSCAD snowflake](https://www.thingiverse.com/thing:2702278), I wanted to explore what could be done beyond its limits. Design 2D and 3D snowflakes from text, hubs, abstracts, SVG artwork, and multiple interlocking planes, then export them for 3D printing or vector workflows.

## Getting Started
- Download the installer or portable package for your operating system from the links above.
- For system-font access in a browser, use Chrome or Edge 103+ in a secure context (HTTPS or localhost). The system font picker may not be available in other browsers.
- AI-powered suggestions require an internet connection and a Gemini API key. Open **Settings & Shortcuts → API Key** in the app to add your key. It is stored in the browser's local storage and sent directly to Google when AI features are used; it is not sent to this app's server. Avoid saving it on shared devices or including it in shared project files.

## OrcaSlicer Plugin

The Pages plugin opens the generator in an OrcaSlicer tab. It requires an OrcaSlicer build with Python plugins and the Pages capability.

1. Download the `snowflake_generator_orcaslicer.py` file from a release that includes it, or build it from the source with `npm install` followed by `npm run build:orca`. The generated file is in `dist-orca`. Keep its filename unchanged: OrcaSlicer imports it as a Python module.
2. In OrcaSlicer, choose **File → Plugins**, open the arrow next to **Browse plugins**, and select **Install local plugin**. Choose the `.py` file and activate the plugin and its Pages capability.
3. Open the **Snowflake Generator** tab. Export a file using the app's normal download controls, then import that file into OrcaSlicer. The documented host API is read-only, so the plugin does not add models directly to the plate.

Fonts and AI features may require internet access; system-font access and downloads depend on the embedded browser and operating system. Plugin pages are reloaded when the tab is reloaded, so save your project before reloading. Browser storage availability depends on the OrcaSlicer webview.
The plugin's **Config** panel explains where to find app settings and how to export; design settings are configured in the generator tab, not in the Plugins dialog.

## What You Can Do
- Create designs/snowflakes from repeating text, per-letter adjustments, hubs, oscillating outlines, abstract patterns and fractals, and imported SVG artwork. SVG artwork can be repeated radially or placed once in the center.
- Add one or more natural crystal patterns in the **Crystal** tab. Select each crystal to adjust its radius, arms, branches, center, growth zone, imperfections, and seed. Enable secondary offshoots when desired. Six arms are typical of natural snow crystals. Crystals are added alongside text and other elements.
- Build one-, two-, or three-plane designs using Base, Cross, and Tilt planes. Choose whether edits apply to all planes or only the active plane.
- Cut assembly slots in 2-plane or 3-plane mode. Optional slot bridges fill gaps between mesh contacts along the slot, follow the plane's thickness and edge profile, and stop at the design's ends; they can be disabled. **Slots work best with even arm counts.** With an odd number of arms, the planes may not interlock or remain connected as reliably; the app warns when you enable slots for an odd-arm design.
- Add a hanging ring to any plane from the 2D preview. Toggle it on for the active plane, adjust its size using the inner/outer diameter readout in mm, and drag the green ring into position; it is included in that plane’s 3D extrusion and exports.
- Mirrored text underlines can have a round, square, or chevron connector. **Underline Length** adjusts the straight arms and **Cap Length** adjusts the connector.
- Preview designs in 2D and 3D, inspect disconnected bodies, and adjust global geometry and appearance settings.
- Export combined or individual planes as STL or 3MF, batch-export planes, and export 2D artwork as SVG or DXF. Selecting multiple planes for STL creates separate files; selecting multiple planes for 3MF creates one file with the planes laid flat side by side. Save and load project JSON files.
- Automatic export estimation (file size, triangle count, export time) and warnings for potential issues (disconnected bodies).

## Assembly

Test-fit the printed planes before applying adhesive. For a three-plane snowflake, hold the **Base** plane, then slide in the **Cross** plane, followed by the **Tilt** plane. Align each plane with its matching slots and press the pieces together gently; do not force a misaligned joint.

![Animated example of the Base, Cross, and Tilt planes sliding together in order](assets/three-plane-assembly.gif)

The animation shows an example with the default three-plane orientation. Slot positions and fit can vary with your design and settings, so check the slots on your own printed pieces.

If the fit is a little loose, a few drops of super glue at the joints can hold the assembled snowflake together nicely. Let the glue set fully before handling or hanging the finished piece. You can also adjust the slot tolerance in the **Planes** tab and re-export the planes for a tighter or looser fit.

## Tutorials
Use the **Settings** button in the app header to open the basic or advanced getting-started tutorial. The advanced walkthrough explains the options in the control-panel tabs and key app settings.

## Removing Floating Body Segments
1. Switch to **3D** and select **ID Bodies**. Disconnected segments are highlighted in orange; the body with the largest surface area on each plane remains unhighlighted.
2. Click a highlighted segment to remove it individually, or choose **Remove all highlighted bodies** to remove them from all visible planes. Check the design first: some disconnected pieces may be intentional.
3. Export the 3D model as usual. Removed segments are excluded from 3D exports; if an export resolution cannot uniquely match a removed segment, the export stops rather than removing the wrong piece.

Removal affects only the current generated 3D model, not the 2D design or saved project settings. Regenerating the model restores the segments. A disconnected-body warning does not necessarily mean slots caused the separation.

## Saving Projects and Defaults
- Use **Save** and **Load** in the app header to save a design to a project JSON file and reopen it later.
- Committed design changes are automatically saved as a browser recovery copy. After a reload, choose **Restore** to recover the copy or **Start fresh** to use startup defaults. A new browser session offers the most recent available copy. Edits still in an uncommitted input may not be included. Duplicated tabs may share a recovery copy. Recovery depends on browser storage and may fail if storage is full, disabled, or cleared; it cannot recover changes made before this feature. Keep saving project files as backups.
- To reuse the current configuration when starting the app, choose **Save Startup Defaults** in **Settings & Shortcuts → Settings**. This is separate from saving a project file. Slot and enabled-plane startup settings can also be saved from their controls.
- Project files contain design settings and imported artwork data. They do not include your API key.

## Screenshots

### Text + Live Preview
![Text tab and live preview](assets/screenshots/text-tab.png)

### Plane Controls (Multi-Plane)
![Planes tab controls](assets/screenshots/planes-tab.png)

### 3D View
![3D preview mode](assets/screenshots/3d-view.png)
![3D preview checking for disconnected bodies](assets/screenshots/3d-preview-disconnected1.png) - the app detects disconnected bodies and highlights them in orange to help identify potential issues before exporting/3d printing.
![3D preview checking for disconnected bodies](assets/screenshots/3d-preview-disconnected2.png)

### Export Options
![Export options](assets/screenshots/export-options.png)
- Exporting in low quality is usually sufficient and faster. Higher quality is available but takes longer to export and files are significantly larger.

## Tips
- Start with simple text and 1 plane to get familiar, then explore more complex features.
- To add a hanging ring, switch to the 2D view, select the target plane, turn on **Hanging ring**, adjust the diameter slider, and drag the green ring onto the desired arm. The ring position is saved with the plane.
- Do most of your modeling in the 2D view to keep things fast and turn off "auto regenerate 3D" for faster editing. With auto regeneration off, use the 3D viewer's force-refresh button to rebuild from the latest settings, including slot and plane changes. Exports use the latest settings even if the 3D preview has not been refreshed. Turn auto regeneration back on for real-time updates.
- Force refresh and project loading clear generated design caches and release the current Manifold module for garbage collection. You can also do this from **Settings → Settings → Clear design cache**; saved projects, defaults, and fonts are retained. The active preview remains visible and regenerated designs use memory again. Browser and WebAssembly memory may not be returned to the operating system immediately.
- A mesh-generation indicator appears in either view while the 3D preview is being built, including after loading a project. Complex operations may still briefly block the interface.
- Keyboard shortcuts can be customized in Settings and are stored in the browser. Shortcuts are disabled while editing inputs or recording shortcuts; browser-reserved shortcuts may not be available.
- Use **ID Bodies** in the 3D preview to inspect disconnected bodies before exporting for 3D printing. Click an orange body to remove it, or remove all highlighted bodies on visible planes; the body with the largest surface area on each plane is retained. Removals apply to 3D exports for the current generated design, not the 2D design or saved project, and are reset when the model is regenerated. Export stops if a removed body cannot be uniquely matched at the chosen resolution. A connectivity warning does not necessarily mean slots caused the separation.
- On the slot pipeline's 2D-union path, the global edge profile is an exact inward fillet/chamfer of the Dimensions edge size, built before slots are cut. The outline and narrow strokes are not widened, and newly cut slot edges remain sharp with square ends to preserve mating clearance.
- Somestimes fillet or chamfers cause problems with the mesh generation. If you are experiencing issues with the mesh try turning off the fillet/chamfer.
- Crystal minimum branch width is measured in design-space millimeters before in-plane scaling. Global boldness widens branches, while scaling down, bevels, fillets, or slots can leave thinner or disconnected features. Inspect the exported model in your slicer before printing. Larger widths may reduce the number or length of branches.
- Crystal arm width can be set from 0.6 to 15 mm before scaling. The growth zone changes branch lengths: Inner emphasizes branches near the center, Outer shortens those near the center to emphasize the tips, and Even keeps the existing balanced growth. Existing crystals using Inner or Outer may therefore look different when reopened.
- When slots and crystals are enabled, the Crystal and Planes controls warn about sampled thin material or a fully cut cross-section, and mark the location in the 2D preview. The check compares the generated plane before and after slot cutting, including other geometry and the edge profile. It samples along each slot and at three heights, so it may miss weak spots and does not prove that a plane is connected or strong enough to print. The 2 mm warning threshold is a conservative starting point for a 0.4 mm FDM nozzle; inspect the slicer and use **ID Bodies** to check connectivity. If automatic 3D regeneration is off, refresh the 3D preview to update the warning.
- Enable Rounded Tips to round arm, branch, and offshoot ends in the preview and exports.
- Secondary offshoots add smaller branches to primary branches. Adjust their number, thickness, spacing density, length (0–300%), and angle (−60° to 60°). Thickness follows branch width until adjusted and respects minimum width and global boldness. When both sides are enabled, pairs mirror across the parent branch, angle is measured from perpendicular, and overlapping offshoots merge with other branches; on one side, angle is measured from the crystal arm and length is limited by space. Space can reduce the number of offshoots. Set the number or length to zero to remove them.
- Crystal center size is 1–45% of the radius; the center may grow to accommodate thick arms.
- Changing the crystal Random Seed replaces its dimensional and branching settings, including minimum branch width, with a reproducible combination. The secondary-offshoot enable state is retained. The same seed reproduces settings for the same crystal type, which you can then edit. Imperfection (0–50%) controls variation between arms; set it to 0% for identical arms.
- SVG and DXF are flat outlines; angled three-plane slots and bevels cannot be fully represented by a 2D outline. Inspect the 3D export for the actual mating surfaces.
- If 3D generation fails, the last successful preview may be out of date. Dismiss the error to keep editing, or use its retry button to rebuild from the current settings. Check the preview and export before printing.
- Slot-cut and hub edge-profile failures are reported rather than deliberately substituting an uncut plane or flat hub. A generated slot mesh with unresolved coincident or open edges can still be displayed and exported with a warning; inspect and repair it in your slicer before printing. These checks do not replace complete validation of the exported file.
- Slot generation does not automatically discard tiny disconnected pieces. Use **ID Bodies** to inspect and remove unwanted pieces explicitly.

## Plane Sync Modes
- Sync All Planes ON (synchronous mode): text, hub, abstract, image, and crystal pattern changes are applied to all enabled planes together.
- Sync All Planes OFF (asynchronous mode): each plane keeps its own independent text/pattern settings, and only the active plane is edited when you change controls.
- In asynchronous mode, the active plane is visually emphasized in 2D and 3D previews so you can quickly see which plane you are editing.

## Share Your Designs
Email a project JSON file or a picture of your design to [44126918+kar883@users.noreply.github.com](mailto:44126918+kar883@users.noreply.github.com). I may add your design as an example in a future update.

## License

This project is licensed under
[Creative Commons Attribution-NonCommercial 4.0 International (CC BY-NC 4.0)](https://creativecommons.org/licenses/by-nc/4.0/).
