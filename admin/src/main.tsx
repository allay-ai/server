import "./index.css";
import { PANEL } from "@/lib/api";

// One build, two panels: the server panel at /panel (since 7.0) and the Allay panel at /admin. Each loads only its own pages.
void (PANEL ? import("./panel/main") : import("./admin"));
