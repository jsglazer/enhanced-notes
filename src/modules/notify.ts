export { registerNotify, unregisterNotify };

// The id of the global item observer. Registered once per plugin run, NOT per
// window: the observer is global, so one per window handled every notification
// several times over, and closing a window could remove the wrong one.
//
// Torn down explicitly on shutdown. `registerObserver` takes no pluginID, so
// Zotero won't unregister it, and a leaked observer keeps a live closure into
// the plugin's scope, which forces a restart before the plugin can be removed.
let notifyID: string | undefined;

function registerNotify(types: _ZoteroTypes.Notifier.Type[]) {
  if (notifyID) {
    return;
  }
  const callback = {
    notify: async (...data: Parameters<_ZoteroTypes.Notifier.Notify>) => {
      if (!addon?.data.alive) {
        unregisterNotify();
        return;
      }
      addon.hooks.onNotify(...data);
    },
  };
  notifyID = Zotero.Notifier.registerObserver(callback, types);
}

function unregisterNotify() {
  if (notifyID) {
    Zotero.Notifier.unregisterObserver(notifyID);
    notifyID = undefined;
  }
}
