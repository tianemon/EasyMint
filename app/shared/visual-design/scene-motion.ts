/** Action-led direction is delivered with the reusable source, not left as a vague style adjective. */
export const SCENE_MOTION: Record<
  string,
  { scenario: string; reference: string; behaviour: string; acceptance: string }
> = {
  minimalism: {
    scenario: 'A writer browses essays and subscribes to a considered journal.',
    reference: '02-line-art',
    behaviour: 'The selected essay opens with a short transition. Reading stays still.',
    acceptance: 'The typography and reading order remain primary. No continuously moving article text.',
  },
  flat: {
    scenario: 'A shopper compares useful design objects, filters the collection and adds to a bag.',
    reference: '01-flat-vector',
    behaviour: 'Geometric product landing, short hover lift and filtered collection re-entry.',
    acceptance: 'Movement follows the actual object and selection. The cart count must update.',
  },
  material: {
    scenario: 'A maker chooses a discussion topic, saves a post and joins a conversation.',
    reference: '08-morph',
    behaviour: 'A tap ripple originates at the pointer. Selected topics and saved posts change the feed.',
    acceptance: 'Directory, feed and saved views differ in content and retain state.',
  },
  glass: {
    scenario: 'A creative team moves between tasks, schedule and files in a calm workspace.',
    reference: '12-aurora-glass',
    behaviour:
      'Preserve the layered backdrop as the user switches workspace panels. Keep the text and controls steady.',
    acceptance: 'Light remains behind content. Clear/frosted modes must differ in background transmission.',
  },
  porcelain: {
    scenario: 'Choose a date and preview a task.',
    reference: 'Porcelain relief B',
    behaviour:
      'A raised key glides inside a recessed track with gentle overshoot. A user gesture triggers two clean synthetic taps 10ms apart at 1600 Hz for view changes and 2200 Hz for dates, with two brief harmonics.',
    acceptance:
      'Preserve the selected date and draft across view changes. Support reduced motion and silent operation when audio is unavailable.',
  },
  neumorphism: {
    scenario: 'A listener adjusts volume, equalization presets and sound settings.',
    reference: '04-3d-render',
    behaviour: 'A physical dial settles into its substrate; gain and equalizer position respond to input.',
    acceptance: 'Depth has one coherent lighting direction; preset selection changes the actual ranges.',
  },
  skeuomorphism: {
    scenario: 'A person changes between daily tasks, notes and an ideas notebook, using physical desk controls.',
    reference: '06-collage',
    behaviour:
      'A short perspective page-opening motion, mechanical switch travel, keycap presses and a movable paper bookmark.',
    acceptance:
      'Paper and ink remain aligned. Switching pages retains the written note, reminder, bookmark and ink colour for each date.',
  },
  'liquid-glass': {
    scenario: 'A listener explores releases, radio and their library with a floating player.',
    reference: 'Approved optical baseline',
    behaviour:
      'Keep refraction strongest at the curved edges. Slide the tab selection and expand the mini-player from its sleeve with an interruptible reverse transition.',
    acceptance:
      'Switch only the frost layer opacity from 0 to 0.5. The underlying optical pixels, geometry, scroll, playback and navigation state must remain unchanged.',
  },
  claymorphism: {
    scenario: 'A person grows a small garden by keeping daily habits.',
    reference: '04-3d-render',
    behaviour: 'Flowers or trees grow in response to a checked habit with a small settling motion.',
    acceptance: 'The habit count and garden progress change with the real checkbox state.',
  },
  business: {
    scenario: 'A project lead reviews delivery dates, filters work and inspects weekly performance.',
    reference: '01-flat-vector',
    behaviour: 'Data bars grow from their baseline when the report opens; navigation stays quick.',
    acceptance: 'No ambient motion in tables. Reports, schedule and project list have different content.',
  },
  luxury: {
    scenario: 'A collector studies a sculptural object and explores the collection.',
    reference: '02-line-art',
    behaviour: 'Switch objects through the thumbnail strip. Zoom into material detail within the image crop.',
    acceptance: 'Preserve the object silhouette and lighting. No automatic spinning or promotional shimmer.',
  },
  bento: {
    scenario: 'A person organizes a day, chooses a date and starts a focus session.',
    reference: '03-isometric',
    behaviour: 'The orbit or graduated countdown moves only while the timer is running.',
    acceptance: 'Pause stops the orbit and clock. Calendar choice updates the agenda.',
  },
  colorful: {
    scenario: 'A learner chooses a creative lesson and opens its exercise.',
    reference: '19-paperclip',
    behaviour:
      'Recompose the cut-paper cover when the lesson changes. Shapes follow pointer or keyboard input on the canvas.',
    acceptance: 'Change the brief, duration, exercise and artwork together; never only the title.',
  },
  retro: {
    scenario: 'A festival visitor explores the programme and reserves a place.',
    reference: '09-bauhaus',
    behaviour: 'A short stepped print reveal and directional programme wipe.',
    acceptance: 'Poster geometry and ink remain crisp; filter changes the actual programme.',
  },
  soft: {
    scenario: 'A person chooses a breathing duration, practices, and records a reflection.',
    reference: '08-morph',
    behaviour: 'A calm orb arrival; inhale/exhale expansion is tied to the running practice.',
    acceptance: 'Do not run the breathing loop while idle. Pause and completion stop it.',
  },
  editorial: {
    scenario: 'A reader opens a cover story and explores the issue contents.',
    reference: '06-collage',
    behaviour: 'The cover image reveals along a clean editorial crop; article reading remains static.',
    acceptance: 'Motion cannot shift text baselines, reading position or article controls.',
  },
  dark: {
    scenario: 'A musician selects tracks and tests a simulated production transport.',
    reference: '10-synthwave',
    behaviour:
      'A playhead tracks the selected waveform. Seeking updates transport time. In the mixer each channel has its own vertical fader and meter.',
    acceptance: 'Pause freezes the transport. The demo explicitly states there is no audio.',
  },
  tech: {
    scenario: 'A network operator watches global relay traffic, selects a node and runs a scan.',
    reference: '22-hud',
    behaviour:
      'Original 30fps globe, real projected coastlines, moving packets, radial instruments and phased scan. Neon uses cyan coasts, pink routes, amber pulses and a violet floor with moving depth lines. Holographic: volumetric dot-land, orbital rings and translucent scan light.',
    acceptance:
      'Modes differ in a still frame and in motion. A relay click updates the camera, current readings and inspector. Scanning pins the original station through probe, trace, lock and report. Moving the viewport during a scan must not retarget it. Keep hologram cool cyan. In neon, use emissive cyan and pink contours with amber packets over the violet horizon. Keep the readings neutral. Stop rendering while hidden and respect reduced motion.',
  },
};
