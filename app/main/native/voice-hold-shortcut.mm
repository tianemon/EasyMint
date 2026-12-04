#import <AppKit/AppKit.h>
#include <Carbon/Carbon.h>
#include <node_api.h>
#include <memory>

namespace {

struct ShortcutMonitor {
  napi_env env;
  napi_ref listener = nullptr;
  id observer = nil;

  void Stop() {
    if (observer) {
      [NSEvent removeMonitor:observer];
      observer = nil;
    }
    if (listener) {
      napi_delete_reference(env, listener);
      listener = nullptr;
    }
  }

  ~ShortcutMonitor() { Stop(); }

  void Send(const char* action) const {
    napi_handle_scope scope;
    if (napi_open_handle_scope(env, &scope) != napi_ok) return;
    napi_value callback, argument, receiver;
    if (napi_get_reference_value(env, listener, &callback) == napi_ok
        && napi_create_string_utf8(env, action, NAPI_AUTO_LENGTH, &argument) == napi_ok
        && napi_get_undefined(env, &receiver) == napi_ok) {
      napi_call_function(env, receiver, callback, 1, &argument, nullptr);
    }
    napi_close_handle_scope(env, scope);
  }
};

napi_value Watch(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2], token;
  void* handle;
  size_t length;
  napi_valuetype callbackType;
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc != 2 || napi_get_buffer_info(env, argv[0], &handle, &length) != napi_ok || length != sizeof(void*)
      || napi_typeof(env, argv[1], &callbackType) != napi_ok || callbackType != napi_function) {
    napi_throw_type_error(env, nullptr, "Expected an NSView handle and a voice shortcut listener");
    return nullptr;
  }
  auto monitor = std::make_unique<ShortcutMonitor>();
  monitor->env = env;
  if (napi_create_reference(env, argv[1], 1, &monitor->listener) != napi_ok) return nullptr;
  auto* state = monitor.get();
  NSView* view = *static_cast<NSView* __unsafe_unretained*>(handle);
  __weak NSWindow* window = view.window;
  // AppKit does not dispatch Command-modified key-up events to the window.
  // A local monitor receives them before that dispatch, without a system-wide event tap.
  state->observer = [NSEvent addLocalMonitorForEventsMatchingMask:(NSEventMaskKeyDown | NSEventMaskKeyUp | NSEventMaskFlagsChanged)
    handler:^NSEvent*(NSEvent* event) {
      NSWindow* target = window;
      if (!target || (event.window ?: NSApp.keyWindow) != target) return event;
      const auto modifiers = event.modifierFlags;
      const bool command = modifiers & NSEventModifierFlagCommand;
      const auto other = NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagShift;
      if (event.type == NSEventTypeKeyDown && event.keyCode == kVK_ANSI_M && command && !(modifiers & other)) {
        if (!event.ARepeat) state->Send("press");
        return nil;
      }
      const bool commandKey = event.keyCode == kVK_Command || event.keyCode == kVK_RightCommand;
      if ((event.type == NSEventTypeKeyUp && event.keyCode == kVK_ANSI_M && command)
          || (event.type == NSEventTypeFlagsChanged && commandKey && !command)) {
        state->Send("release");
      }
      return event;
    }];
  if (!state->observer) {
    napi_throw_error(env, nullptr, "Could not subscribe to the local voice shortcut");
    return nullptr;
  }
  if (napi_create_external(env, state, [](napi_env, void* value, void*) {
        delete static_cast<ShortcutMonitor*>(value);
      }, nullptr, &token) != napi_ok) return nullptr;
  monitor.release();
  return token;
}

napi_value Unwatch(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  void* value;
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc == 1 && napi_get_value_external(env, argv[0], &value) == napi_ok) {
    static_cast<ShortcutMonitor*>(value)->Stop();
  }
  return nullptr;
}

}  // namespace

NAPI_MODULE_INIT() {
  const napi_property_descriptor properties[] = {
    {"watch", nullptr, Watch, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"unwatch", nullptr, Unwatch, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, 2, properties);
  return exports;
}
