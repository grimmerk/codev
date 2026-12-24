// Clicks on one window never make the app active: calls AppKit's private
// -[NSWindow _setPreventsActivation:] on it.
// And the window stays on screen while its app is hidden (canHide, public).
//
// Why: on macOS 27 a click on Electron's `type: 'panel'` window activates the
// app although its style mask says it must not
// (https://github.com/electron/electron/issues/53889). Once Electron
// fixes that, only keepWhenHidden is still needed.
//
// Private API: never in the Mac App Store build (src/pill-no-activate.ts
// decides), and a macOS without the method is a `false`, not a crash.
// Node-API only, so one binary serves every Electron version.
#import <AppKit/AppKit.h>
#include <node_api.h>

// The window of (win.getNativeWindowHandle()), or nil for anything else.
static NSWindow *WindowArgument(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  void *data = nullptr;
  size_t length = 0;
  bool is_buffer = false;
  if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) == napi_ok && argc == 1 &&
      napi_is_buffer(env, argv[0], &is_buffer) == napi_ok && is_buffer &&
      napi_get_buffer_info(env, argv[0], &data, &length) == napi_ok && data &&
      length == sizeof(void *)) {
    // Electron's handle is the bytes of an NSView pointer.
    NSView *view = (__bridge NSView *)(*reinterpret_cast<void **>(data));
    return view.window;
  }
  return nil;
}

static napi_value JsBoolean(napi_env env, bool value) {
  napi_value result;
  napi_get_boolean(env, value, &result);
  return result;
}

// → boolean: was the private method there and called?
static napi_value PreventActivation(napi_env env, napi_callback_info info) {
  NSWindow *window = WindowArgument(env, info);
  SEL selector = NSSelectorFromString(@"_setPreventsActivation:");
  if (!window || ![window respondsToSelector:selector]) return JsBoolean(env, false);
  using Setter = void (*)(id, SEL, BOOL);
  reinterpret_cast<Setter>([window methodForSelector:selector])(window, selector, YES);
  return JsBoolean(env, true);
}

// Public API: the window stays on screen while its app is hidden, and showing
// it does not unhide the app. → boolean: was there a window?
static napi_value KeepWhenHidden(napi_env env, napi_callback_info info) {
  NSWindow *window = WindowArgument(env, info);
  if (!window) return JsBoolean(env, false);
  window.canHide = NO;
  return JsBoolean(env, true);
}

static void Export(napi_env env, napi_value exports, const char *name, napi_callback callback) {
  napi_value fn;
  if (napi_create_function(env, name, NAPI_AUTO_LENGTH, callback, nullptr, &fn) == napi_ok) {
    napi_set_named_property(env, exports, name, fn);
  }
}

static napi_value Init(napi_env env, napi_value exports) {
  Export(env, exports, "preventActivation", PreventActivation);
  Export(env, exports, "keepWhenHidden", KeepWhenHidden);
  return exports;
}

NAPI_MODULE(pill_no_activate, Init)
