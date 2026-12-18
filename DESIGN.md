---
name: Reship — Cut the Seal
description: A tactile parcel opening into an existing-project transfer.
colors:
  ink: "#171715"
  cream: "#ece2ca"
  orange: "#f25320"
  muted: "#bcb6a6"
  line: "#57564d"
  orange-hover: "#ff6b34"
  field-border: "#736d5e"
  error: "#ffb59e"
typography:
  display:
    fontFamily: "Manrope, Arial, sans-serif"
    fontSize: "clamp(38px, 4.5vw, 62px)"
    fontWeight: 800
    lineHeight: 1.08
    letterSpacing: "-2.3px"
  body:
    fontFamily: "Manrope, Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.8
  label:
    fontFamily: "Manrope, Arial, sans-serif"
    fontSize: "11px"
    fontWeight: 400
rounded:
  field: "5px"
  mobile-control: "6px"
  control: "8px"
spacing:
  compact: "10px"
  field: "20px"
  section: "32px"
components:
  button-primary:
    backgroundColor: "{colors.orange}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "17px 28px"
  button-primary-hover:
    backgroundColor: "{colors.orange-hover}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "17px 28px"
  input:
    textColor: "{colors.cream}"
    rounded: "{rounded.field}"
    padding: "14px"
---

# Design System: Reship — Cut the Seal

## Overview

**Creative North Star: "Cut the Seal"**

The selected world is macro packaging: black cardboard, enormous cream printing and an orange adhesive strip. Materials occupy the surface rather than sitting inside a decorative hero. The closed parcel carries the offer; opening reveals a stable, readable transfer form.

**Key Characteristics:**
- Viewport-scale cropped printing.
- One diagonal orange opening gesture.
- Real material textures, geometry, lighting and shadows.
- Native controls that remain usable without WebGL.

## Colors

Charcoal ink is the ground, cream is the readable foreground, and orange identifies the seal and primary action. Muted cream supports secondary copy. Material rendering uses warm key light and a restrained cool fill; rendered colors vary with lighting rather than redefining CSS tokens.

**The Action Color Rule.** Orange carries opening and saving; it is not scattered across decorative panels.

## Typography

Manrope is self-hosted at weights 400 and 800. The heavy weight makes the physical printing and direct actions emphatic; the regular weight carries instructions and fields. Canvas lettering is decorative; essential offer copy and actions remain HTML.

- Display: 38–62px responsive, weight 800; 39px on narrow layouts.
- Wordmark: 43px closed desktop; 35px closed mobile; 34px in the open form header.
- Body: 14px with 1.8 line height; mobile introduction 12px.
- Labels: 11px; field entries 13px desktop and 16px mobile to avoid focus zoom.

## Layout

The parcel fills 100svh with minimum heights of 680px desktop and 720px mobile. The closed arrangement uses a top-left offer, diagonal seal, right guarantee label and persistent bottom action dock. The 650px breakpoint stacks the dock and adds a readability scrim behind upper copy; the 1000px breakpoint reduces spacing.

The open form is centered within 1140px and desktop side margins of 48px. Two columns separate the estimate from fields. At 650px they stack, with 19px side margins. Fields retain native labels and validation. The scene stops changing while the user types.

## Elevation & Depth

The parcel and tape use Three.js mesh geometry, physical materials and directional-light shadows. Generated paper and adhesive textures are actual material maps with embedded provenance. Paper lettering is drawn into a canvas texture and splits across hinged surfaces. The bottom dock has a recessed seam and a soft upward shadow. The HTML guarantee label uses translucent film styling; it is not an interactive card.

**The Stable Form Rule.** Physical motion ends before data entry; the camera never drifts while someone fills out the form.

## Shapes

The cardboard scene has scored planes and a curled adhesive strip. Controls use 5–8px radii, thin cream/olive borders and no ornamental pill system. Icons are authored SVGs with consistent rounded strokes.

## Components

### Primary action

Orange fill, dark heavy text, arrow SVG, 8px radius (6px on mobile). Hover brightens to orange-hover and lifts 1px; active depresses 1px. Focus uses a 2px cream outline. The transfer save action explicitly stores a local draft.

### URL dock

A framed URL input and orange action remain available while the parcel is closed. Skip opening is an underlined secondary action. Mobile stacks the input and action; neither requires a drag gesture.

### Peel control

A semantic button sits over the diagonal mesh. Pointer dragging drives the peel; click, keyboard activation, and touch tap also open. Reduced-motion mode skips the timeline. Scene loading or failure never removes form access.

### Transfer fields

Thin field-border stroke, dark translucent fill, cream entries and readable muted placeholders. Required fields use native validation; hours use quarter-hour increments. Invalid hours show an em dash rather than a misleading value. Live status reports saved drafts or storage failures.

### Secondary actions

Close the box restores the closed scene and focus to the peel button. Skip opening bypasses motion. Opening makes hidden closed-state actions inert; the revealed heading receives focus.

## Do's and Don'ts

### Do:
- **Do** keep product terms and form controls semantic and accessible independently of the scene.
- **Do** use real mesh deformation and material lighting for the peel.
- **Do** preserve a stable readable form, keyboard controls, reduced motion and a non-WebGL route.
- **Do** maintain explicit local-draft status until a real submission integration exists.

### Don't:
- **Don't** return to the rejected terminal or generic split-hero direction.
- **Don't** let an animation gate the project transfer.
- **Don't** invent live tracking, fulfillment statistics or submission confirmations.
- **Don't** treat browser previews or software-rendered captures as proof of performance on real phones.

## Opening and modal revision
The approved landing remains unchanged. Opening now follows an explicit 2.4-second timeline, peeling the seal before hinging the lids. A CSS rip runs when WebGL is unavailable; only reduced motion and Skip bypass it. Intake is a native modal dialog styled as a warm cream packing slip inside the box, with inset layered edges, paper grain and orange action. The box scene stays behind it. The dialog owns scrolling, traps focus natively, closes on Escape or Close the box and restores focus to the seal.

## Tape and landing refinement
User requested removal of the small top-left brand/offer block and below-tape caption. Both are removed; the giant parcel print, guarantee label and action dock remain. Tape uses light, tracked Manrope 400 packaging print along its lower edge, baked onto the moving texture. Both margins have staggered irregular tears. The center strip rips left-to-right in small tension releases, leaving narrow bonded fibers before the box opens. Drag release continues from the dragged position.
