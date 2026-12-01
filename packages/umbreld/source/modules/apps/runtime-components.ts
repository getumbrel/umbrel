import {z} from 'zod'

/**
 * A single Umbrel app may contain components that need different execution
 * environments. Runtime is declared per component, never per whole app.
 *
 * This is a routing contract only: a backend must still pass its own runtime
 * capability checks before it may install or start the component.
 */
export const AppRuntimeComponentSchema = z.object({
	id: z.string().min(1).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
	runtime: z.enum(['native-termux', 'linux-userspace', 'qemu-vm']),
	architecture: z.enum(['arm64', 'x64', 'any']).default('any'),
	entrypoint: z.string().min(1),
	args: z.array(z.string()).default([]),
	dependsOn: z.array(z.string()).default([]),
	ports: z.array(z.number().int().min(1).max(65535)).default([]),
}).strict().superRefine((component, context) => {
	if (component.dependsOn.includes(component.id)) {
		context.addIssue({code: z.ZodIssueCode.custom, message: 'A component cannot depend on itself', path: ['dependsOn']})
	}
})

export const AppRuntimeComponentsSchema = z.array(AppRuntimeComponentSchema).min(1).superRefine((components, context) => {
	const ids = new Set<string>()
	for (const [index, component] of components.entries()) {
		if (ids.has(component.id)) {
			context.addIssue({code: z.ZodIssueCode.custom, message: `Duplicate runtime component id: ${component.id}`, path: [index, 'id']})
		}
		ids.add(component.id)
	}
	for (const [index, component] of components.entries()) {
		for (const dependency of component.dependsOn) {
			if (!components.some((candidate) => candidate.id === dependency)) {
				context.addIssue({code: z.ZodIssueCode.custom, message: `Unknown component dependency: ${dependency}`, path: [index, 'dependsOn']})
			}
		}
	}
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
		if (component.architecture !== 'any' && component.architecture !== architecture) {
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
