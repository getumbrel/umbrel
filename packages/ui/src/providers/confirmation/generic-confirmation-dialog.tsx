import React, {useEffect, useId, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {Checkbox, checkboxContainerClass, checkboxLabelClass} from '@/components/ui/checkbox'
import {cn} from '@/lib/utils'
import type {ConfirmationOptions, ConfirmationResult} from '@/providers/confirmation/types'

interface GenericConfirmationDialogProps {
	isOpen: boolean
	options: ConfirmationOptions | null
	onResolve: (result: ConfirmationResult) => void
	onReject: (reason?: any) => void
}

export const GenericConfirmationDialog: React.FC<GenericConfirmationDialogProps> = ({
	isOpen,
	options,
	onResolve,
	onReject,
}) => {
	const {t} = useTranslation()
	const [applyToAllChecked, setApplyToAllChecked] = useState(false)
	const checkboxId = useId()
	const safeActionRef = useRef<HTMLButtonElement>(null)

	// Reset checkbox state when dialog options change (i.e., a new confirmation opens)
	useEffect(() => {
		if (isOpen) {
			setApplyToAllChecked(false)
		}
	}, [isOpen, options])

	if (!options) {
		// Render nothing if options are null (e.g., during fade-out animation or initial state)
		return null
	}

	const {title, message, actions, icon: IconComponent, showApplyToAll} = options

	// If the action represents a user cancellation (with the value "cancel"),
	// propagate the promise rejection so callers can distinguish cancellation from
	// other confirmed actions. Otherwise, resolve with the chosen value.
	const handleActionClick = (value: string | number) => {
		if (value === 'cancel') {
			// Treat this as an explicit cancellation
			onReject('cancel')
			return
		}
		onResolve({actionValue: value, applyToAll: showApplyToAll ? applyToAllChecked : false})
	}

	// Use onOpenChange for dismissal (clicking outside, pressing Esc)
	const handleOpenChange = (open: boolean) => {
		if (!open) {
			// Trigger reject only if the dialog was intentionally closed by the user
			// without choosing an action.
			onReject('Dialog dismissed by user')
		}
	}

	// One Enter mustn't do something destructive: next to a destructive action,
	// Cancel takes the initial focus (or, without one, the last other choice,
	// where Cancel goes by convention)
	const safeAction = actions.some((action) => action.variant === 'destructive')
		? (actions.find((action) => action.value === 'cancel') ??
			actions.findLast((action) => action.variant !== 'destructive'))
		: undefined

	return (
		<AlertDialog open={isOpen} onOpenChange={handleOpenChange}>
			<AlertDialogContent
				// Opening would otherwise put focus on the first action, which is the
				// destructive one: it overrides the safe action's autoFocus
				onOpenAutoFocus={(event) => {
					if (!safeActionRef.current) return
					event.preventDefault()
					safeActionRef.current.focus({preventScroll: true})
				}}
			>
				<AlertDialogHeader icon={IconComponent}>
					<AlertDialogTitle>{title}</AlertDialogTitle>
					{message && <AlertDialogDescription>{message}</AlertDialogDescription>}
				</AlertDialogHeader>

				{/* Action Buttons */}
				<AlertDialogFooter>
					{actions.map((action) => (
						<AlertDialogAction
							key={action.label}
							variant={action.variant || 'default'}
							onClick={() => handleActionClick(action.value)}
							ref={action === safeAction ? safeActionRef : undefined}
							autoFocus={action === safeAction}
						>
							{action.label}
						</AlertDialogAction>
					))}
				</AlertDialogFooter>

				{/* "Apply to all" checkbox (only if enabled) */}
				{showApplyToAll && (
					<AlertDialogFooter>
						<div className={cn(checkboxContainerClass)}>
							<Checkbox
								id={checkboxId}
								checked={applyToAllChecked}
								onCheckedChange={(checked) => setApplyToAllChecked(!!checked)}
								className='h-4 w-4 rounded-4'
							/>
							<label htmlFor={checkboxId} className={cn(checkboxLabelClass, 'text-12 text-white/40')}>
								{t('apply-to-all')}
							</label>
						</div>
					</AlertDialogFooter>
				)}
			</AlertDialogContent>
		</AlertDialog>
	)
}
