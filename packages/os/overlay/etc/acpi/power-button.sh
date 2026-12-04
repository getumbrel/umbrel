#!/bin/bash

# Configuration
RECOVERY_SEQUENCE_COUNT=10
LISTEN_TIME=1
STATE_FILE="/tmp/power_button_state"
PASSWORD_RESET_FLAG="/tmp/password_reset_flag"
RESET_LOCK="/tmp/power_button_reset.lock"
SSH_RESET_FLAG="/run/umbrel-ssh-reset"

yaml_file="/home/umbrel/umbrel/umbrel.yaml"

# Changes umbrel.yaml by writing the changed file out beside it and renaming
# that over it. yq's own in-place edit empties the file and then copies into
# it, since its temporary file is on another filesystem, and what it finds
# empty or half written it leaves that way: on a full disk, in a power cut,
# or for umbreld to read and save again at that moment.
edit_umbrel_yaml() {
  temporary_file="${yaml_file}.power-button"
  if edited=$(yq eval "$1" "${yaml_file}") \
    && [ -n "${edited}" ] \
    && printf '%s\n' "${edited}" > "${temporary_file}" \
    && chmod --reference="${yaml_file}" "${temporary_file}" \
    && sync "${temporary_file}" \
    && mv "${temporary_file}" "${yaml_file}"; then
    return 0
  fi
  rm -f "${temporary_file}"
  return 1
}

reset_umbrel_password() {
  echo "umbrel:umbrel" | chpasswd

  if ! [ -f "$yaml_file" ]; then
    echo "Error: File not found."
    return
  fi

  JSON=$(cat "$user_json" 2>/dev/null)

  if ! yq eval . "${yaml_file}" >/dev/null 2>&1; then
    echo "Error: Invalid YAML file."
    return
  fi

  if ! yq -e .user.hashedPassword "${yaml_file}" >/dev/null 2>&1 <<<"$JSON"; then
    echo "Error: Password property not found in the YAML file."
    return
  fi

  if edit_umbrel_yaml '.user.hashedPassword = "$2b$10$PDwSSnPmfCQJh3x72KjKs.Nb7NgU62gftuic991GkRyFMcIowpTv2" | del(.user.totpUri)'; then
    echo "Password updated successfully."
  else
    echo "Error: Could not store the password."
  fi
}

# Turn SSH on with password login, so the device can still be reached when its
# web UI can't. Whoever can press the button can reach the device anyway.
enable_ssh() {
  # yq has nothing to edit in a file that doesn't exist yet
  [ -f "${yaml_file}" ] || echo "{}" > "${yaml_file}"

  if edit_umbrel_yaml '.settings.ssh.enabled = true | .settings.ssh.passwordAuthentication = true'; then
    rm -f "${SSH_RESET_FLAG}"
    echo "SSH turned on."
  else
    # The device is most in need of a way in when umbrel.yaml can't be read or
    # its disk can't be written to. The reset can't be stored then, so SSH is
    # told of it with a flag (see /opt/umbrel-ssh/umbrel-ssh), which lasts
    # until the next boot, or until a reset that can be stored.
    touch "${SSH_RESET_FLAG}"
    echo "Could not store the SSH settings. SSH turned on until the next boot."
  fi

  # Applies the above, and the password that was just reset. systemd refuses
  # to start SSH again right after it has failed to start a few times, as it
  # does with an umbrel.yaml it can't read, unless told to forget that.
  systemctl reset-failed ssh.service
  systemctl restart ssh.service

  # Stored or not, the reset is for SSH to be on. A reset that was stored can
  # still leave it off: on a disk with room for umbrel.yaml and then none for
  # the password that goes with it, SSH can't start by its settings.
  if ! systemctl is-active --quiet ssh.service; then
    touch "${SSH_RESET_FLAG}"
    echo "SSH did not start. SSH turned on until the next boot."
    systemctl reset-failed ssh.service
    systemctl restart ssh.service
  fi
}

# Function to handle power button presses
handle_press() {
  # Append the current timestamp to the state file
  echo "$(date +%s)" >> "${STATE_FILE}"

  # Check if the last n button presses happened recently
  num_entries=$(wc -l < "${STATE_FILE}")
  last_timestamps=$(tail -n "${RECOVERY_SEQUENCE_COUNT}" "${STATE_FILE}")
  first_timestamp=$(echo "${last_timestamps}" | head -n 1)
  last_timestamp=$(echo "${last_timestamps}" | tail -n 1)
  total_allowed_duration=$((LISTEN_TIME * RECOVERY_SEQUENCE_COUNT))
  if [[ "${num_entries}" -ge "${RECOVERY_SEQUENCE_COUNT}" ]] && [[ $((last_timestamp - first_timestamp)) -lt "${total_allowed_duration}" ]]; then
    echo "Power button pressed! Recovery sequence detected. Initiating factory reset."
    # This flag indicates that a password reset has been initiated so the previous button presses
    # don't also initiate a reset
    touch "${PASSWORD_RESET_FLAG}"
    # Every press after the tenth is a reset of its own. One at a time, so
    # that they don't write to umbrel.yaml over each other.
    (
      flock 9
      reset_umbrel_password
      enable_ssh
    ) 9> "${RESET_LOCK}"

    # Remove the password reset flag after all previous button press event handlers have died
    # so future resets will work.
    sleep "${LISTEN_TIME}"
    rm "${PASSWORD_RESET_FLAG}"
    exit
  fi

  # Listen for additional button presses
  echo "Power button pressed! Listening for additional button presses for ${LISTEN_TIME} seconds..."
  sleep "${LISTEN_TIME}"

  # Read the latest timestamp
  latest_timestamp=$(tail -n 1 "${STATE_FILE}")

  new_num_entries=$(wc -l < "${STATE_FILE}")
  if [[ "${num_entries}" != "${new_num_entries}" ]] || [[ -e "${PASSWORD_RESET_FLAG}" ]]; then
    # Another button press has been registered or a recovery has just been initiated.
    # Exit this handler.
    exit
  fi
}

# Check if we should do any special handling and exit early if we do.
handle_press

# If we get here no special handling is needed and we should trigger a shutdown.
echo "Nothing else happened. Shutting down the system."
poweroff