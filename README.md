DCS but in GeoFS — DOGFIGHT
Version: 6.8.1
Project: DCS but in GeoFS
Type: GeoFS userscript

DCS but in GeoFS adds an on-demand air-combat sandbox to GeoFS. Spawn AI F-16 opponents, bring in Navy F/A-18 wingmen, take on a moving ground convoy, and use the custom HUD, multifunction display, weapons, and visual effects.
Features
AI air combat
- Spawn F-16 bandits head-on, ahead of your aircraft.
- Start dogfight missions with up to seven bandits.
- AI flight behavior includes energy management, lift-limited G, induced drag, gravity effects, and stall/recovery behavior.
- Bandits use one-circle and two-circle fighting, vertical maneuvers, yo-yos, extensions when low on energy, and defensive reactions to incoming threats.
- Bandits can launch AIM-9s and deploy flares when threatened.
Friendly aircraft
- Spawn up to three Navy F/A-18 wingmen.
- Wingmen can support the engagement with guns and rockets.
Ground convoy
- Spawn a moving convoy of seven vehicles and eight dismounts.
- Vehicle types include technicals, a van, an APC, a truck, a gun truck, and a fuel tanker.
- Some ground units can fire back.
- Track vehicle-destruction progress through the convoy mission.
Weapons and countermeasures
- Gun simulation with a custom F-16 EEGS-inspired gun funnel.
- Selectable rockets and AIM-9 missiles.
- Player and AI flares.
- Reload support for rockets, AIM-9s, and flares.
- Missile, rocket, gunfire, impact, smoke, flare, and explosion effects.
- Weapon and threat audio callouts.
Displays and interface
- Custom HUD overlay and status panels.
- Multifunction display with RDR and TGP-style modes, target selection, lock, and zoom.
- Radar Warning Receiver-style threat display.
- Mission panel with objective, progress, and target bearing/range.
- Spawner/status interface and in-game callouts.
- Fight replay support integrated with GeoFS replay.
Note: The SAM battery network and radar-guided SAM launches are not included in this version. Countermeasure flares remain part of the air-combat system.

Installation
Userscript manager
1. Install a userscript manager such as Tampermonkey.
2. Create a new userscript.
3. Replace its contents with the entire DCS but in GeoFS script.
4. Save the script.
5. Open GeoFS and allow the simulator to finish loading.
The script requires page-context execution because it reads GeoFS's own page objects. Keep @grant none unchanged.
Developer console
For temporary testing, paste the complete script into the GeoFS page's developer console after GeoFS has fully loaded.
Keyboard controls
Key	Action
U	Switch between rockets and AIM-9
Shift + U	Reload rockets, AIM-9s, and flares
L	Fire the currently selected weapon
T (hold)	Fire the gun; release to stop
Q	Dispense a burst of flares
M	Cycle the MFD mode
S	Lock the nearest eligible MFD/pod contact
D	Select the next MFD target


Keyboard commands are ignored while typing in an input, textarea, or select field. Releasing the gun key or switching away from the browser clears the held-gun state.
In-game panels
Missions
- Dogfight: Select one to seven F-16s and start a DCA Sweep objective.
- Spawn: Select one to three Navy wingmen and add them to your side.
- Convoy: Spawn the moving convoy and start a Convoy Interdiction objective.
- Abort: End the active mission.
- The panel displays the mission name, objective, progress, and target bearing/range.
MFD
The MFD can be changed between RDR and TGP display modes. Its on-screen controls provide target lock, target selection, and zoom. The M, S, and D keys provide quick access to mode, lock, and next-target actions.
Console API
After the script loads, the following object is exposed:
window.geoStrike
Member	Description
geoStrike.state	Current simulation state
geoStrike.config	Runtime configuration values
geoStrike.spawn(n)	Spawn n F-16 bandits
geoStrike.wingman()	Spawn one Navy F/A-18 wingman
geoStrike.convoy	Convoy controls and status methods
geoStrike.missions	Mission controls and current mission
geoStrike.mfd	MFD controls and status
geoStrike.rockets()	Fire the rocket salvo
geoStrike.reset()	Reset the simulation state
geoStrike.diagnostics()	Return a diagnostic status object


For a quick status report, run:
geoStrike.diagnostics()
The diagnostic report includes GeoFS/Cesium availability, aircraft state, pause state, version, weather, bandit status and flight phase, wingman status, active effects, and whether the main overlays are mounted.
Requirements and compatibility
- GeoFS must be fully loaded before the script starts.
- A WebGL-capable browser is required.
- The script uses GeoFS page objects and the Cesium viewer.
- The userscript must execute in the page context.
- The script matches the GeoFS domains listed in its userscript metadata.
Compatibility with specific GeoFS releases, browsers, or other userscripts has not been independently documented. Conflicts with other scripts that modify the same GeoFS objects or overlays are possible.
Troubleshooting
The panels or effects do not appear
- Confirm GeoFS has finished loading.
- Check that the userscript is enabled and running in page context.
- Confirm the browser supports WebGL.
- Run geoStrike.diagnostics() in the page console and check the GeoFS, Cesium, projector, and overlay fields.
The script says it is already online
- The script uses a duplicate-start guard (window.__STRIKE). Reload the GeoFS page to start a fresh instance.
Keyboard controls do not respond
- Make sure the game page has focus.
- Click outside text fields and dropdowns before using keyboard controls.
- Check that another userscript or browser shortcut is not intercepting the key.
The MFD or HUD is missing
- Wait for GeoFS and its Cesium viewer to finish initializing, then reload the page if the interface does not mount.
Resetting
Run:
geoStrike.reset()
Reloading the GeoFS page also clears the current userscript instance.
Credits and disclaimer
Project name: DCS but in GeoFS.

DCS but in GeoFS is an unofficial community userscript for the GeoFS flight simulator. It is not affiliated with or endorsed by GeoFS. All combat systems and effects are simulated in the game.
