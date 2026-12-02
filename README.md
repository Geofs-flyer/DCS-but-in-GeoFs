GeoStrike — DOGFIGHT
Version: 6.8.0
Type: GeoFS userscript
Author: GeoStrike workbench

GeoStrike adds an on-demand combat and mission sandbox to GeoFS. It features AI F-16 opponents, a simulated flight-energy model, weapon and countermeasure systems, a moving ground convoy, optional friendly wingmen, and custom tactical displays.
Features
Air combat
- Spawn AI F-16 bandits on demand for head-on engagements.
- AI aircraft use an energy-based flight model with lift-limited G, induced drag, gravity effects, and stall/recovery behavior.
- Opponents use changing engagement tactics, including extensions, yo-yos, vertical maneuvers, and defensive breaks.
- Up to 7 bandits are supported by the script's configured maximum.
Weapons and countermeasures
- Switch between rockets and AIM-9 missiles.
- Fire the selected weapon and hold the gun control for sustained gunfire.
- Use flares to attempt to decoy incoming heat-seeking missiles.
- Bandit aircraft can also deploy flares.
- Rearm the player's rockets, AIM-9s, and flares.
Ground convoy
- Includes a moving ground convoy made up of seven vehicles and eight dismounts.
- Ground units are represented in the tactical display and can be engaged during a sortie.
Friendly aircraft
- Spawn Navy F/A-18 wingmen to join the flight.
- The script supports up to three wingmen.
Displays and effects
- Custom GeoStrike HUD and on-screen status panels.
- A movable MFD with radar and targeting-pod-style display modes.
- Radar warning receiver (RWR) contacts and threat indications.
- Gun-funnel sight symbology.
- Visual effects for smoke, flares, weapon trails, impacts, and explosions.
- Audio callouts and warning sounds.
- A separate fight recorder that can replay the engagement alongside GeoFS replay.
Mission and diagnostics tools
- Includes a mission interface and a spawner/status interface.
- Exposes a geoStrike object in the browser console for spawning aircraft, resetting the scenario, accessing mission/MFD systems, and checking diagnostics.
Note: The SAM battery network and its radar-guided launch system are not part of this version. Countermeasure flares remain included.

Installation
GeoStrike must run in the GeoFS page context because it reads GeoFS and Cesium page objects.
Option 1: Userscript manager
1. Install a userscript manager that supports page-context execution, such as Tampermonkey.
2. Create a new userscript.
3. Paste the entire GeoStrike script into the editor.
4. Save the script and make sure it is enabled.
5. Open GeoFS in a WebGL-capable browser and allow the simulator to finish loading.
6. The GeoStrike panels should appear when the script boots.
If your userscript manager offers an execution-context setting, use page context / raw page execution. The script metadata uses @grant none, @inject-into page, and @sandbox raw.
Option 2: Browser developer console
1. Open GeoFS and wait until the simulator has fully loaded.
2. Open the browser's developer tools and select the Console.
3. Paste the complete script and run it.
The developer-console method is temporary: the script will need to be run again after a page reload.
Keyboard controls
Controls are handled by the page while GeoStrike is active. Key presses are ignored when typing in an input, textarea, or select field.
Key	Action
U	Toggle weapon selection between rockets and AIM-9
Shift + U	Rearm rockets, AIM-9s, and flares
L	Fire the currently selected weapon
/ (hold)	Fire the gun; release the key to stop
Q	Dispense a burst of flares
M	Change the MFD display mode
S	Lock the nearest eligible contact with the MFD/pod
D	Cycle to the next target


The script also clears the held-gun state when the browser window loses focus.
Console API
After successful startup, GeoStrike exposes window.geoStrike (available as geoStrike in the page console).
Command	Description
geoStrike.state	Read the live internal state object
geoStrike.config	Read the configuration values
geoStrike.spawn(n)	Spawn n AI bandits
geoStrike.wingman()	Spawn a friendly wingman
geoStrike.convoy	Access the convoy system
geoStrike.missions	Access the mission system
geoStrike.mfd	Access the MFD system
geoStrike.rockets()	Fire rockets directly
geoStrike.reset()	Reset the current scenario
geoStrike.diagnostics()	Return a status report about GeoFS, Cesium, the aircraft, AI, effects, and mounted UI


Example:
geoStrike.diagnostics()
The diagnostics report includes the script version, GeoFS/Cesium availability, projector status, player aircraft position, pause state, bandit and wingman status, active effects, and whether the overlay/HUD are mounted.
Requirements and compatibility
- GeoFS must be fully loaded before the script starts.
- A WebGL-capable browser is required.
- The script relies on GeoFS page objects and the Cesium viewer/API.
- Run it in the GeoFS page context; an isolated userscript sandbox may not expose the required objects.
- The userscript metadata matches GeoFS domains including geo-fs.com and geofs.com, with and without subdomains.
- The script is marked @noframes, so it runs in the top-level page rather than embedded frames.
The source does not specify a guaranteed GeoFS release range or a tested browser/version matrix.
Troubleshooting
The panels or effects do not appear
- Confirm GeoFS has completely loaded before running the script.
- Confirm the userscript manager is injecting into the page context.
- Check that the browser supports WebGL and that GeoFS's Cesium viewer is available.
- Run geoStrike.diagnostics() in the page console and inspect the returned status.
The console says GeoStrike is already online
- The script uses window.__STRIKE as a duplicate-start guard. If it is already set, another copy will not start.
The gun keeps firing after switching windows
- The script listens for the browser window's blur event and clears the held-gun state. Refocus the GeoFS page and try again.
A visual or runtime error is reported
- Check the browser console for [STRIKE] messages. The HUD diagnostics may also show a visual error.
Resetting
Use the in-game interface if it provides a reset control, or run:
geoStrike.reset()
This resets the scenario state and clears active combat entities/effects managed by the script. Reloading GeoFS also ends the current page session.
Credits
- Project: GeoStrike — DOGFIGHT
- Script author metadata: GeoStrike workbench
- Version: 6.8.0
Disclaimer
GeoStrike is an unofficial userscript for use with the GeoFS flight simulator. It is not an official GeoFS feature or product.
