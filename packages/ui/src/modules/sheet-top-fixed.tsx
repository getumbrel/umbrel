import {Portal} from '@radix-ui/react-portal'
import {createContext, ReactNode, useContext, useState} from 'react'

// Each window keeps its own content alive (see modules/window-manager), so each
// has its own fixed layer rather than one found by id
const SheetFixedContext = createContext<{
	target: HTMLDivElement | null
	setTarget: (element: HTMLDivElement | null) => void
} | null>(null)

export function SheetFixedProvider({children}: {children: ReactNode}) {
	const [target, setTarget] = useState<HTMLDivElement | null>(null)
	return <SheetFixedContext value={{target, setTarget}}>{children}</SheetFixedContext>
}

export function SheetFixedTarget() {
	const context = useContext(SheetFixedContext)
	return <div ref={context?.setTarget} />
}

export function SheetFixedContent({children}: {children: ReactNode}) {
	const context = useContext(SheetFixedContext)
	// Nothing to portal into until the target has mounted
	if (!context?.target) return null
	return <Portal container={context.target}>{children}</Portal>
}
