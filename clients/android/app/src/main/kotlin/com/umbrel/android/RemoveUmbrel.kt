package com.umbrel.android

import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import com.umbrel.android.ui.MainTheme

/** Removing an Umbrel, from the list, Profile or the sign-in sheet. Matches iOS. */
internal object RemoveUmbrel {
	const val ACTION = "Remove from this phone"
}

@Composable
internal fun RemoveUmbrelDialog(onDismiss: () -> Unit, onRemove: () -> Unit) {
	AlertDialog(
		onDismissRequest = onDismiss,
		title = { Text("Remove this Umbrel?") },
		text = {
			Text(
				"Nothing on your Umbrel is deleted. If photo backup is on, it stops until you add " +
					"this Umbrel again and turn backup back on.",
			)
		},
		confirmButton = {
			TextButton(onClick = {
				onDismiss()
				onRemove()
			}) { Text("Remove", color = MainTheme.red) }
		},
		dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
	)
}
