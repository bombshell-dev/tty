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
 * for it. Returns false when it has not. Only backgrounds carry these colors
 * into a transition, so the default is the default background. */
static bool reported_color(struct Clayterm *ct, Clay_Color *c) {
  if (!ct_color_is_terminal(*c))
    return true;
  uint32_t word = c->g < 0 ? ct->theme_bg : ct->theme_palette[(uint8_t)c->g];
  *c = clay_color(0xff000000u | (word & COLOR_MASK));
  return (word & CLAYTERM_THEME_KNOWN) != 0;
}

/* The endpoints stay as declared, so a terminal-themed one is emitted as its
 * own SGR code (transitions-spec 7.4). */
static Clay_Color lerp_color(Clay_Color a, Clay_Color b, float t) {
  if (t <= 0.0f)
    return a;
  if (t >= 1.0f || (a.r == b.r && a.g == b.g && a.b == b.b && a.a == b.a))
    return b;
  Clay_Color from = a, to = b;
  struct Clayterm *ct = Clay_GetCurrentContext()->errorHandler.userData;
  if (!reported_color(ct, &from) || !reported_color(ct, &to))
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

static bool apply(Clay_TransitionCallbackArguments args, float eased,
                  bool done) {
  if (args.properties & CLAY_TRANSITION_PROPERTY_X) {
    args.current->boundingBox.x =
        lerpf(args.initial.boundingBox.x, args.target.boundingBox.x, eased);
  }
  if (args.properties & CLAY_TRANSITION_PROPERTY_Y) {
    args.current->boundingBox.y =
        lerpf(args.initial.boundingBox.y, args.target.boundingBox.y, eased);
  }
  if (args.properties & CLAY_TRANSITION_PROPERTY_WIDTH) {
    args.current->boundingBox.width = lerpf(
        args.initial.boundingBox.width, args.target.boundingBox.width, eased);
  }
  if (args.properties & CLAY_TRANSITION_PROPERTY_HEIGHT) {
    args.current->boundingBox.height = lerpf(
        args.initial.boundingBox.height, args.target.boundingBox.height, eased);
  }
  if (args.properties & CLAY_TRANSITION_PROPERTY_BACKGROUND_COLOR) {
    args.current->backgroundColor = lerp_color(
        args.initial.backgroundColor, args.target.backgroundColor, eased);
  }
  if (args.properties & CLAY_TRANSITION_PROPERTY_OVERLAY_COLOR) {
    args.current->overlayColor =
        lerp_color(args.initial.overlayColor, args.target.overlayColor, eased);
  }
  if (args.properties & CLAY_TRANSITION_PROPERTY_BORDER_COLOR) {
    args.current->borderColor =
        lerp_color(args.initial.borderColor, args.target.borderColor, eased);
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
    struct Clayterm *ct = Clay_GetCurrentContext()->errorHandler.userData;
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
