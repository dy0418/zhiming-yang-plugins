// 全部通道适配器。顺序决定 list_channels 里的显示顺序和「第一个配置好的通道」的取舍。
import { dingtalkGroup, dingtalkUser } from "./dingtalk.mjs";
import { feishuGroup, feishuUser } from "./feishu.mjs";
import { pushplus } from "./pushplus.mjs";
import { serverchan } from "./serverchan.mjs";
import { wecomGroup, wecomUser } from "./wecom.mjs";

export const providers = [dingtalkGroup, dingtalkUser, feishuGroup, feishuUser, wecomGroup, wecomUser, serverchan, pushplus];
export const providerOf = (type) => providers.find((provider) => provider.type === type);
