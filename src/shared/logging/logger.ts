import { ContextLogger } from "./context";
export { configureLog } from "./context";
import { ILogObj, Logger } from "tslog";

const _logger = new Logger<ILogObj>({ type: "json", name: "Allay-Server" });
export const logger = new ContextLogger(_logger);
