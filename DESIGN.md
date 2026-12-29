# Recordly editor design

## Controls

Reuse the [shared UI components](src/components/ui) and the surrounding HeroUI patterns. Use theme tokens for surfaces, text, borders and focus. Keep keyboard focus visible and give icon buttons accessible names.

Always use red for destructive actions, including Remove Folder. Use the theme’s danger styling for menu items and destructive buttons. Keep the danger styling visible at rest, on hover and on keyboard focus, and use a label that names the action.

## Motion

- For resizing, use `.motion-height`, `.motion-reveal` or the shared `--ui-spring`. Its [critically damped spring](src/lib/uiSpring.ts) settles without overshooting nearby controls.
- Use `--ui-feedback` for color and opacity changes and `--ui-enter` for entrances. See [the shared motion styles](src/lib/uiMotion.css) for existing classes.
- Transition only the properties that change. Keep elements mounted so rapid selections can reverse mid-transition. Gate custom spring transitions with `motion-safe:` or `prefers-reduced-motion: no-preference`.
- Keep direct manipulation tied to the pointer. A timeline row can spring to a new height while the playhead and trim handles stay aligned with time.

## Timeline

Clip and zoom share the available height equally until a third track appears. Then hovering a block expands its track and compacts the others. Moving through gaps, seeking or changing selection preserves the last hovered track. Captions sit inside the clip and follow its height.
