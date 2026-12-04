import {tw} from '@/utils/tw'

// A soft shadow under words that stand on photographs: the bar's date and its
// view line, where tiles have all but faded back in, and the words on a
// year's or a month's card. A bright picture would otherwise swallow them.
export const titleShadowClass = tw`[text-shadow:0_1px_2px_rgb(0_0_0/0.45),0_0_16px_rgb(0_0_0/0.35)] contrast-more:[text-shadow:0_0_2px_rgb(0_0_0),0_1px_3px_rgb(0_0_0/0.9),0_0_16px_rgb(0_0_0/0.8)]`
