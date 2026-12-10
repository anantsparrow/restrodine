package net.restrodine.app

/** Node inside the app (nodejs-mobile). It can start only once per process. */
object NodeBridge {
    init {
        System.loadLibrary("node")
        System.loadLibrary("native-lib")
    }

    /** Runs Node with these arguments; returns only when Node exits. */
    external fun startNode(arguments: Array<String>): Int
}
