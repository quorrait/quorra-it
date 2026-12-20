package com.quorrait.dispatch.taptopay;

import android.content.pm.PackageManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "TapToPayEducation")
public class TapToPayEducationPlugin extends Plugin {
    @PluginMethod
    public void showHowToTap(PluginCall call) {
        JSObject result = new JSObject();
        result.put("presented", false);
        call.resolve(result);
    }

    @PluginMethod
    public void hasNfc(PluginCall call) {
        boolean hasNfc = getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_NFC);
        JSObject result = new JSObject();
        result.put("hasNfc", hasNfc);
        call.resolve(result);
    }
}
