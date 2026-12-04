import React from 'react'
import {RiPauseFill, RiPlayFill} from 'react-icons/ri'
import {TbAlertCircle} from 'react-icons/tb'

import {MusicEqualizer} from '@/features/files/components/floating-islands/audio-island/equalizer'
import {CircularProgress} from '@/features/files/components/shared/circular-progress'
import {IslandPill} from '@/modules/floating-island/pill'

interface MinimizedContentProps {
	fileName: string
	isPlaying: boolean
	currentTime: number
	duration: number
	analyserNode?: AnalyserNode
	authorizationFailed: boolean
}

export const MinimizedContent: React.FC<MinimizedContentProps> = ({
	fileName,
	isPlaying,
	currentTime,
	duration,
	analyserNode,
	authorizationFailed,
}) => {
	const progress = duration ? (currentTime / duration) * 100 : 0

	return (
		<IslandPill
			glyph={
				authorizationFailed ? (
					<TbAlertCircle className='size-5 shrink-0 text-white/60' />
				) : (
					<CircularProgress progress={progress} size={20}>
						{isPlaying ? <RiPauseFill className='h-3 w-3' /> : <RiPlayFill className='ml-0.5 h-3 w-3' />}
					</CircularProgress>
				)
			}
			label={fileName}
			trailing={!authorizationFailed && <MusicEqualizer isPlaying={isPlaying} analyserNode={analyserNode} />}
		/>
	)
}
