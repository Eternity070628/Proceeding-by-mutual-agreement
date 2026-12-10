import { Platform } from 'react-native';
import type {
  DeviceBridgeAdapter,
  DeviceBridgeResult,
  DeviceCapabilityId,
  DeviceCapabilityStatus,
} from '@agree-then-go/domain';

export interface NativeDeviceProvider {
  providerName: string;
  isAvailable(): Promise<boolean>;
  invoke<T = unknown>(payload?: Record<string, unknown>): Promise<DeviceBridgeResult<T>>;
}

interface CapabilityDescriptor {
  id: DeviceCapabilityId;
  label: string;
  supportedPlatforms: readonly string[];
  unavailableReason: string;
}

const CAPABILITY_DESCRIPTORS: readonly CapabilityDescriptor[] = [
  {
    id: 'nfc_tap_join',
    label: '近场碰一碰入群（NFC）',
    supportedPlatforms: ['android', 'ios'],
    unavailableReason: '当前安装包未集成厂商 NFC 原生桥接模块，请使用邀请码或系统分享入群',
  },
  {
    id: 'wearable_health_context',
    label: '穿戴设备步行/运动健康参考',
    supportedPlatforms: ['android', 'ios'],
    unavailableReason: '当前安装包未集成穿戴健康 SDK，已保持手动选择活动强度',
  },
  {
    id: 'cross_device_handoff',
    label: '跨设备流转接续',
    supportedPlatforms: ['android', 'ios'],
    unavailableReason: '当前运行环境未检测到厂商跨设备流转服务，已通过实时云同步保持多端一致',
  },
];

const registeredProviders = new Map<DeviceCapabilityId, NativeDeviceProvider>();

/**
 * Extension hook for registering an authentic OEM / native SDK implementation
 * when built into a custom Expo Dev Client or vendor native package.
 */
export function registerDeviceProvider(
  id: DeviceCapabilityId,
  provider: NativeDeviceProvider,
): void {
  registeredProviders.set(id, provider);
}

export function unregisterDeviceProvider(id: DeviceCapabilityId): void {
  registeredProviders.delete(id);
}

/**
 * Honest capability probe & bridge adapter. Never fabricates hardware callbacks.
 */
export const deviceBridge: DeviceBridgeAdapter = {
  async probeCapability(id: DeviceCapabilityId): Promise<DeviceCapabilityStatus> {
    const descriptor = CAPABILITY_DESCRIPTORS.find((item) => item.id === id);
    if (!descriptor) {
      return {
        id,
        label: id,
        available: false,
        platformSupported: false,
        providerName: null,
        reason: '未知设备扩展能力',
      };
    }

    const platformSupported = descriptor.supportedPlatforms.includes(Platform.OS);
    const provider = registeredProviders.get(id);

    if (!platformSupported) {
      return {
        id: descriptor.id,
        label: descriptor.label,
        available: false,
        platformSupported: false,
        providerName: null,
        reason: `当前平台（${Platform.OS}）不支持该原生硬件能力`,
      };
    }

    if (!provider) {
      return {
        id: descriptor.id,
        label: descriptor.label,
        available: false,
        platformSupported: true,
        providerName: null,
        reason: descriptor.unavailableReason,
      };
    }

    try {
      const available = await provider.isAvailable();
      return {
        id: descriptor.id,
        label: descriptor.label,
        available,
        platformSupported: true,
        providerName: provider.providerName,
        reason: available ? `已接入 ${provider.providerName}` : descriptor.unavailableReason,
      };
    } catch {
      return {
        id: descriptor.id,
        label: descriptor.label,
        available: false,
        platformSupported: true,
        providerName: provider.providerName,
        reason: '原生能力探测失败，已降级为不可用态',
      };
    }
  },

  async getCapabilities(): Promise<DeviceCapabilityStatus[]> {
    return Promise.all(CAPABILITY_DESCRIPTORS.map((d) => deviceBridge.probeCapability(d.id)));
  },

  async invokeCapability<T = unknown>(
    id: DeviceCapabilityId,
    payload?: Record<string, unknown>,
  ): Promise<DeviceBridgeResult<T>> {
    const status = await deviceBridge.probeCapability(id);
    const provider = registeredProviders.get(id);

    if (!status.available || !provider) {
      return {
        ok: false,
        capability: id,
        available: false,
        message: status.reason,
      };
    }

    return provider.invoke<T>(payload);
  },
};
