import {z} from 'zod'

const QemuVmSchema = z
	.object({
		machine: z.string().min(1).optional(),
		memoryMiB: z.number().int().min(128).max(65536).default(1024),
		cpus: z.number().int().min(1).max(32).default(2),
		diskImage: z.string().min(1),
		diskSizeGiB: z.number().int().min(1).max(512).default(8),
		// A guest must have a boot source. Use a kernel/initrd pair or UEFI firmware.
		kernel: z.string().min(1).optional(),
		initrd: z.string().min(1).optional(),
		kernelArgs: z.string().max(4096).optional(),
		firmware: z.string().min(1).optional(),
	})
	.strict()
	.superRefine((vm, context) => {
		if (!vm.kernel && !vm.firmware) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: 'QEMU VM requires a kernel or firmware boot source',
				path: ['kernel'],
			})
		}
		if (vm.initrd && !vm.kernel) {
			context.addIssue({code: z.ZodIssueCode.custom, message: 'An initrd requires a kernel', path: ['initrd']})
		}
	})

/**
 * A single Umbrel app may contain components that need different execution
 * environments. Runtime is declared per component, never per whole app.
 *
 * This is a routing contract only: a backend must still pass its own runtime
 * capability checks before it may install or start the component.
 */
export const AppRuntimeComponentSchema = z
	.object({
		id: z
			.string()
			.min(1)
			.regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
		runtime: z.enum(['native-termux', 'linux-userspace', 'qemu-vm']),
		architecture: z.enum(['arm64', 'x64', 'any']).default('any'),
		entrypoint: z.string().min(1),
		rootfs: z.string().min(1).optional(),
		qemu: QemuVmSchema.optional(),
		args: z.array(z.string()).default([]),
		dependsOn: z.array(z.string()).default([]),
		ports: z.array(z.number().int().min(1).max(65535)).default([]),
	})
	.strict()
	.superRefine((component, context) => {
		if (component.runtime === 'qemu-vm' && !component.qemu) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: 'QEMU components require a qemu VM configuration',
				path: ['qemu'],
			})
		}
		if (component.runtime !== 'qemu-vm' && component.qemu) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: 'qemu configuration is only valid for qemu-vm components',
				path: ['qemu'],
			})
		}
		if (component.runtime === 'linux-userspace' && !component.rootfs) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: 'Linux userspace components require a rootfs path',
				path: ['rootfs'],
			})
		}
		if (component.dependsOn.includes(component.id)) {
			context.addIssue({
				code: z.ZodIssueCode.custom,
				message: 'A component cannot depend on itself',
				path: ['dependsOn'],
			})
		}
	})

export const AppRuntimeComponentsSchema = z
	.array(AppRuntimeComponentSchema)
	.min(1)
	.superRefine((components, context) => {
		const ids = new Set<string>()
		for (const [index, component] of components.entries()) {
			if (ids.has(component.id)) {
				context.addIssue({
					code: z.ZodIssueCode.custom,
					message: `Duplicate runtime component id: ${component.id}`,
					path: [index, 'id'],
				})
			}
			ids.add(component.id)
		}
		const byId = new Map(components.map((component) => [component.id, component]))
		for (const [index, component] of components.entries()) {
			for (const dependency of component.dependsOn) {
				if (!byId.has(dependency)) {
					context.addIssue({
						code: z.ZodIssueCode.custom,
						message: `Unknown component dependency: ${dependency}`,
						path: [index, 'dependsOn'],
					})
				}
			}
		}

		// Reject dependency cycles before a supervisor can deadlock while starting
		// components. Use a three-colour DFS so shared dependencies remain valid.
		const visiting = new Set<string>()
		const visited = new Set<string>()
		const reported = new Set<string>()
		const visit = (id: string, trail: string[]) => {
			if (visiting.has(id)) {
				const cycleStart = trail.indexOf(id)
				const cycle = [...trail.slice(cycleStart), id].join(' -> ')
				if (!reported.has(cycle)) {
					reported.add(cycle)
					context.addIssue({
						code: z.ZodIssueCode.custom,
						message: `Runtime component dependency cycle: ${cycle}`,
						path: [components.findIndex((component) => component.id === id), 'dependsOn'],
					})
				}
				return
			}
			if (visited.has(id)) return
			const component = byId.get(id)
			if (!component) return
			visiting.add(id)
			for (const dependency of component.dependsOn) visit(dependency, [...trail, id])
			visiting.delete(id)
			visited.add(id)
		}
		for (const component of components) visit(component.id, [])
	})

export type AppRuntimeComponent = z.infer<typeof AppRuntimeComponentSchema>
export type AppRuntimeKind = AppRuntimeComponent['runtime']

export type AppRuntimeCapabilities = Record<AppRuntimeKind, boolean>

export type AppRuntimePlan = {
	componentId: string
	requestedRuntime: AppRuntimeKind
	status: 'ready' | 'unsupported'
	reason?: string
}

/**
 * Resolve each component independently. A missing VM backend must not move
 * native components into a VM (or vice versa).
 */
export function planAppRuntime(
	components: AppRuntimeComponent[],
	capabilities: AppRuntimeCapabilities,
	architecture: 'arm64' | 'x64',
): AppRuntimePlan[] {
	return components.map((component): AppRuntimePlan => {
		if (
			component.runtime !== 'qemu-vm' &&
			component.architecture !== 'any' &&
			component.architecture !== architecture
		) {
			return {
				componentId: component.id,
				requestedRuntime: component.runtime,
				status: 'unsupported',
				reason: `Requires ${component.architecture}; device is ${architecture}`,
			}
		}

		if (!capabilities[component.runtime]) {
			return {
				componentId: component.id,
				requestedRuntime: component.runtime,
				status: 'unsupported',
				reason: `Runtime backend unavailable: ${component.runtime}`,
			}
		}

		return {
			componentId: component.id,
			requestedRuntime: component.runtime,
			status: 'ready',
		}
	})
}
