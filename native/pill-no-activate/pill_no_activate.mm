// Clicks on one window never make the app active: calls AppKit's private
// -[NSWindow _setPreventsActivation:] on it.
//
// Why: on macOS 27 a click on Electron's `type: 'panel'` window activates the
// app although its style mask says it must not
// (https://github.com/electron/electron/issues/53889). Delete this directory
// and src/pill-no-activate.ts once Electron fixes that.
//
// Private API: never in the Mac App Store build (src/pill-no-activate.ts
// decides), and a macOS without the method is a `false`, not a crash.
// Node-API only, so one binary serves every Electron version.
#import <AppKit/AppKit.h>
#include <node_api.h>

// (win.getNativeWindowHandle()) → boolean: was the method there and called?
static napi_value PreventActivation(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  void *data = nullptr;
  size_t length = 0;
  bool is_buffer = false;
  bool done = false;
  if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) == napi_ok && argc == 1 &&
      napi_is_buffer(env, argv[0], &is_buffer) == napi_ok && is_buffer &&
      napi_get_buffer_info(env, argv[0], &data, &length) == napi_ok && data &&
      length == sizeof(void *)) {
    // Electron's handle is the bytes of an NSView pointer.
    NSView *view = (__bridge NSView *)(*reinterpret_cast<void **>(data));
    NSWindow *window = view.window;
    SEL selector = NSSelectorFromString(@"_setPreventsActivation:");
    if (window && [window respondsToSelector:selector]) {
      using Setter = void (*)(id, SEL, BOOL);
      reinterpret_cast<Setter>([window methodForSelector:selector])(window, selector, YES);
      done = true;
    }
  }
  napi_value result;
  napi_get_boolean(env, done, &result);
  return result;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value fn;
  if (napi_create_function(env, "preventActivation", NAPI_AUTO_LENGTH, PreventActivation, nullptr, &fn) == napi_ok) {
    napi_set_named_property(env, exports, "preventActivation", fn);
  }
  return exports;
}

NAPI_MODULE(pill_no_activate, Init)
