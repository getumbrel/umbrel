// The app's own pages. Anything else a ?redirect= may name (an app's proxied
// login, a page umbreld serves itself) is loaded as a document.
const APP_PATH = /^\/(?:$|files|photos|app-store|community-app-store|settings|machines|edit-widgets)(?:[/?#]|$)/

/** Whether a path is one of the app's own pages, as opposed to one umbreld serves itself */
export const isAppPath = (pathname: string) => APP_PATH.test(pathname)
