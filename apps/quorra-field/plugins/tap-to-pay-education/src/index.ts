import { registerPlugin } from "@capacitor/core";
import type { TapToPayEducationPlugin } from "./definitions";

const TapToPayEducation = registerPlugin<TapToPayEducationPlugin>("TapToPayEducation", {
  web: () => ({
    showHowToTap: async () => ({ presented: false }),
    hasNfc: async () => ({ hasNfc: false }),
  }),
});

export * from "./definitions";
export { TapToPayEducation };
