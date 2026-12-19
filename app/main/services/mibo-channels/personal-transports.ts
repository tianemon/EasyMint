import { qq } from "./personal-qq";
import { weixin } from "./personal-weixin";
import type { ChannelTransport } from "./types";

export { startWeixinLogin } from "./personal-weixin";

export const personalTransports: ChannelTransport[] = [qq, weixin];
