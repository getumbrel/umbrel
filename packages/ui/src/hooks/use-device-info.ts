import {hostEnvironmentMap, LOADING_DASH, UmbrelHostEnvironment, UNKNOWN} from '@/constants'
import {trpcReact} from '@/trpc/trpc'

type UiHostInfo = {
	icon?: string
	title: string
}

type DeviceInfoT =
	| {
			isLoading: true
			data: undefined
			uiData: UiHostInfo
	  }
	| {
			isLoading: false
			data: {
				umbrelHostEnvironment?: UmbrelHostEnvironment
				device?: string
				modelNumber?: string
				serialNumber?: string
				osVersionName?: string
			}
			uiData: UiHostInfo
	  }

export function useDeviceInfo(): DeviceInfoT {
	const osQ = trpcReact.system.version.useQuery()
	// What the device is is asked before there is an account (onboarding), and
	// by the owner after: a member is refused it, so it is not asked for until
	// the one signed in is known to be the owner
	const existsQ = trpcReact.user.exists.useQuery()
	const noAccountYet = existsQ.data === false
	const userQ = trpcReact.user.get.useQuery(undefined, {enabled: !noAccountYet})
	const canAsk = noAccountYet || userQ.data?.role === 'owner'
	const deviceInfoQ = trpcReact.systemNg.device.getIdentity.useQuery(undefined, {enabled: canAsk})

	const isLoading = osQ.isLoading || existsQ.isLoading || (!noAccountYet && userQ.isLoading) || deviceInfoQ.isLoading
	if (isLoading) {
		return {
			isLoading: true,
			data: undefined,
			uiData: {
				icon: undefined,
				title: LOADING_DASH,
			},
		} as const
	}

	const umbrelHostEnvironment: UmbrelHostEnvironment | undefined = deviceInfoToHostEnvironment(deviceInfoQ.data)

	const device = deviceInfoQ.data?.device
	const modelNumber = deviceInfoQ.data?.model
	const serialNumber = deviceInfoQ.data?.serial
	const osVersionName = osQ.data?.name

	return {
		isLoading,
		data: {
			umbrelHostEnvironment,
			device,
			modelNumber,
			serialNumber,
			osVersionName,
		},
		uiData: umbrelHostEnvironment
			? {
					icon: hostEnvironmentMap[umbrelHostEnvironment].icon,
					title: device || LOADING_DASH,
				}
			: {
					icon: undefined,
					title: UNKNOWN(),
				},
	}
}

export function deviceInfoToHostEnvironment(deviceInfo?: {productName: string}): UmbrelHostEnvironment | undefined {
	if (!deviceInfo) {
		return undefined
	}

	if (deviceInfo.productName.toLowerCase().includes('umbrel pro')) {
		return 'umbrel-pro'
	}

	if (deviceInfo.productName.toLowerCase().includes('umbrel home')) {
		return 'umbrel-home'
	}

	if (deviceInfo.productName.toLowerCase().includes('raspberry pi')) {
		return 'raspberry-pi'
	}

	if (deviceInfo.productName.toLowerCase().includes('docker')) {
		return 'docker-container'
	}

	// We return unknown and render a generic server icon
	return 'unknown'
}
