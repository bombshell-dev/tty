#ifndef CLAYTERM_TRANSITIONS_H
#define CLAYTERM_TRANSITIONS_H

#include <stdbool.h>
#include <stdint.h>
#include "../clay/clay.h"

#define CT_EASING_LINEAR 0
#define CT_EASING_EASE_IN 1
#define CT_EASING_EASE_OUT 2
#define CT_EASING_EASE_IN_OUT 3

/* A Clay_Color with a negative red channel carries a terminal-themed color:
 * green is the ANSI palette index, or negative for the terminal default. */
static inline bool ct_color_is_terminal(Clay_Color c) { return c.r < 0; }

/* Clay carries one border color through a transition, only copying and
 * comparing its bytes. Its four channels hold the resolved foreground paint
 * of each side, in top, right, bottom, left order; they are not numbers. */
typedef union {
  Clay_Color color;
  uint32_t fg[4];
} BorderColors;

bool ct_handler_linear(Clay_TransitionCallbackArguments args);
bool ct_handler_ease_in(Clay_TransitionCallbackArguments args);
bool ct_handler_ease_out(Clay_TransitionCallbackArguments args);
bool ct_handler_ease_in_out(Clay_TransitionCallbackArguments args);

bool (*ct_handler_for(int kind))(Clay_TransitionCallbackArguments);

#endif
