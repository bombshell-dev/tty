#include "transitions.h"
#include "clayterm.h"

static float clampf(float v, float lo, float hi) {
  if (v < lo) {
    return lo;
  } else if (v > hi) {
    return hi;
  } else {
    return v;
  }
}

static float ease_in(float t) { return t * t; }

static float ease_out(float t) {
  float inv = 1.0f - t;
  return 1.0f - inv * inv;
}

static float ease_in_out(float t) {
  if (t < 0.5f) {
    return 2.0f * t * t;
  } else {
    float inv = 1.0f - t;
    return 1.0f - 2.0f * inv * inv;
  }
}

static float lerpf(float a, float b, float t) { return a + (b - a) * t; }

/* Replace a terminal-themed color with the RGB value the terminal reported
 * for it, its default color being the foreground when fg. Returns false when
 * it has not. */
static bool reported_color(struct Clayterm *ct, Clay_Color *c, int fg) {
  if (!ct_color_is_terminal(*c))
    return true;
  uint32_t rgb;
  if (!known_rgb(ct, symbolic_cell(clay_paint(*c, 0, !fg)), fg, &rgb))
    return false;
  *c = clay_color(0xff000000u | rgb);
  return true;
}

/* The endpoints stay as declared, so a terminal-themed one is emitted as its
 * own SGR code (transitions-spec 7.4). */
static Clay_Color lerp_color(struct Clayterm *ct, Clay_Color a, Clay_Color b,
                             float t, int fg) {
  if (t <= 0.0f)
    return a;
  if (t >= 1.0f || (a.r == b.r && a.g == b.g && a.b == b.b && a.a == b.a))
    return b;
  Clay_Color from = a, to = b;
  if (!reported_color(ct, &from, fg) || !reported_color(ct, &to, fg))
    return t < 0.5f ? a : b;
  Clay_Color out;
  out.a = lerpf(from.a, to.a, t);
  if (from.a == to.a || out.a <= 0) {
    out.r = lerpf(from.r, to.r, t);
    out.g = lerpf(from.g, to.g, t);
    out.b = lerpf(from.b, to.b, t);
    return out;
  }
  /* Weighted by alpha (transitions-spec 7.5). Rounded, because the division
   * can land just under a whole channel value and cells truncate. */
  float wa = from.a * (1.0f - t) / out.a;
  float wb = to.a * t / out.a;
  out.r = __builtin_floorf(from.r * wa + to.r * wb + 0.5f);
  out.g = __builtin_floorf(from.g * wa + to.g * wb + 0.5f);
  out.b = __builtin_floorf(from.b * wa + to.b * wb + 0.5f);
  return out;
}

static Clay_Color lerp_border_colors(struct Clayterm *ct, Clay_Color a,
                                     Clay_Color b, float t) {
  BorderColors from = {.color = a}, to = {.color = b}, out;
  for (int side = 0; side < 4; side++) {
    Clay_Color c = lerp_color(ct, clay_color(from.fg[side]),
                              clay_color(to.fg[side]), t, 1);
    out.fg[side] = clay_paint(c, (uint32_t)(c.a + 0.5f), 0);
  }
  return out.color;
}

/* Move both edges of a box along the layout grid (renderer-spec 7.11).
 * Boxes that share an edge at both ends of a transition then share it
 * throughout. Rounding the size on its own would pull them apart. */
static void lerp_span(float *start, float *size, float from, float from_size,
                      float to, float to_size, float t, bool resize,
                      bool x_axis) {
  *start = Clay__Snap(lerpf(from, to, t), x_axis);
  if (resize)
    *size =
        Clay__Snap(lerpf(from + from_size, to + to_size, t), x_axis) - *start;
}

static bool apply(Clay_TransitionCallbackArguments args, float eased,
                  bool done) {
  struct Clayterm *ct = Clay_GetCurrentContext()->errorHandler.userData;
  /* Without a position property only the size applies, but measuring it
   * between both edges keeps the sizes of neighbors adding up. */
  Clay_BoundingBox from = args.initial.boundingBox,
                   to = args.target.boundingBox;
  Clay_BoundingBox *box = &args.current->boundingBox;
  if (args.properties &
      (CLAY_TRANSITION_PROPERTY_X | CLAY_TRANSITION_PROPERTY_WIDTH))
    lerp_span(&box->x, &box->width, from.x, from.width, to.x, to.width, eased,
              args.properties & CLAY_TRANSITION_PROPERTY_WIDTH, true);
  if (args.properties &
      (CLAY_TRANSITION_PROPERTY_Y | CLAY_TRANSITION_PROPERTY_HEIGHT))
    lerp_span(&box->y, &box->height, from.y, from.height, to.y, to.height,
              eased, args.properties & CLAY_TRANSITION_PROPERTY_HEIGHT, false);
  if (args.properties & CLAY_TRANSITION_PROPERTY_BACKGROUND_COLOR) {
    args.current->backgroundColor =
        lerp_color(ct, args.initial.backgroundColor,
                   args.target.backgroundColor, eased, 0);
  }
  if (args.properties & CLAY_TRANSITION_PROPERTY_OVERLAY_COLOR) {
    args.current->overlayColor = lerp_color(ct, args.initial.overlayColor,
                                            args.target.overlayColor, eased, 0);
  }
  if (args.properties & CLAY_TRANSITION_PROPERTY_BORDER_COLOR) {
    args.current->borderColor = lerp_border_colors(
        ct, args.initial.borderColor, args.target.borderColor, eased);
  }
  if (args.properties & CLAY_TRANSITION_PROPERTY_BORDER_WIDTH) {
    args.current->borderWidth.left = (uint16_t)lerpf(
        args.initial.borderWidth.left, args.target.borderWidth.left, eased);
    args.current->borderWidth.right = (uint16_t)lerpf(
        args.initial.borderWidth.right, args.target.borderWidth.right, eased);
    args.current->borderWidth.top = (uint16_t)lerpf(
        args.initial.borderWidth.top, args.target.borderWidth.top, eased);
    args.current->borderWidth.bottom = (uint16_t)lerpf(
        args.initial.borderWidth.bottom, args.target.borderWidth.bottom, eased);
    args.current->borderWidth.betweenChildren =
        (uint16_t)lerpf(args.initial.borderWidth.betweenChildren,
                        args.target.borderWidth.betweenChildren, eased);
  }
  if (!done) {
    ct->frames.current->animating_count++;
  }
  return done;
}

static float progress(Clay_TransitionCallbackArguments args) {
  if (args.duration <= 0.0f) {
    return 1.0f;
  } else {
    return clampf(args.elapsedTime / args.duration, 0.0f, 1.0f);
  }
}

bool ct_handler_linear(Clay_TransitionCallbackArguments args) {
  float p = progress(args);
  return apply(args, p, p >= 1.0f);
}

bool ct_handler_ease_in(Clay_TransitionCallbackArguments args) {
  float p = progress(args);
  return apply(args, ease_in(p), p >= 1.0f);
}

bool ct_handler_ease_out(Clay_TransitionCallbackArguments args) {
  float p = progress(args);
  return apply(args, ease_out(p), p >= 1.0f);
}

bool ct_handler_ease_in_out(Clay_TransitionCallbackArguments args) {
  float p = progress(args);
  return apply(args, ease_in_out(p), p >= 1.0f);
}

bool (*ct_handler_for(int kind))(Clay_TransitionCallbackArguments) {
  switch (kind) {
  case CT_EASING_EASE_IN:
    return ct_handler_ease_in;
  case CT_EASING_EASE_OUT:
    return ct_handler_ease_out;
  case CT_EASING_EASE_IN_OUT:
    return ct_handler_ease_in_out;
  case CT_EASING_LINEAR:
  default:
    return ct_handler_linear;
  }
}
