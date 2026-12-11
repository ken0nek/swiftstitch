import CalcJS
import JavaScriptEventLoop

// Without the executor an `async` export returns a Promise that never settles.
JavaScriptEventLoop.installGlobalExecutor()
