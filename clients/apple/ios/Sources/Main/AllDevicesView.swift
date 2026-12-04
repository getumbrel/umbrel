import SwiftUI
import UmbrelKit

// The device switcher: a black screen with the Umbrel mark, a "+"
// to add another device, and a card per saved device showing that device's wallpaper,
// render, name and current status. Tapping a card opens that device; long-pressing it
// offers to remove it.
struct AllDevicesView: View {
	let devices: [SavedDevice]
	@Binding var connectionSnapshots: [String: DeviceConnectionSnapshot]
	var onConfigStorageIssue: (Config.StorageIssue) -> Void
	var onSelect: (SavedDevice) -> Void
	var onAdd: () -> Void
	let removingDeviceId: String?
	var onRemove: (SavedDevice) -> Void

	@State private var confirmingRemoval: SavedDevice?

	// iPhone Duo puts the + in the side column, which would leave the mark alone in
	// an empty top bar, so there it heads the list instead.
	@State private var controlsInSideColumn = false
	@State private var listWidth: CGFloat = 0
	@State private var fold: FoldBand?

	var body: some View {
		NavigationStack {
			list
				.modifier(SideColumnReader(isInSideColumn: $controlsInSideColumn))
				.toolbar {
					if !controlsInSideColumn {
						// The mark is a logo, not a control, so it sits in the bar without glass
						ToolbarItem(placement: .topBarLeading) {
							mark.padding(.leading, 8)
						}
						.sharedBackgroundVisibility(.hidden)
					}
					ToolbarItem(placement: .primaryAction) {
						Button(action: onAdd) { Label("Add Umbrel", systemImage: "plus") }
							.tint(.white)
							.disabled(removingDeviceId != nil)
					}
				}
				.alert(
					RemoveUmbrel.confirmTitle,
					isPresented: Binding(
						get: { confirmingRemoval != nil },
						set: { if !$0 { confirmingRemoval = nil } }
					),
					presenting: confirmingRemoval
				) { device in
					Button("Remove", role: .destructive) { onRemove(device) }
					Button("Cancel", role: .cancel) {}
				} message: { _ in
					Text(RemoveUmbrel.confirmMessage)
				}
		}
	}

	// The bar sizes plain images down like symbols, so a fixed frame keeps the mark the
	// same size in the bar and in the list.
	private var mark: some View {
		Image("UmbrelMark")
			.resizable()
			.scaledToFit()
			.frame(width: 39, height: 19)
			.fixedSize()
			.foregroundStyle(.white)
			.accessibilityHidden(true)
	}

	private var list: some View {
		ZStack(alignment: .top) {
			Color.black.ignoresSafeArea()

			ScrollView(showsIndicators: false) {
				VStack(spacing: 12) {
					if controlsInSideColumn {
						mark
							.padding(.leading, 8)
							.frame(maxWidth: .infinity, alignment: .leading)
							.padding(.bottom, 8)
					}
					// Cards keep their iPhone width: two columns on a wide window, with the gap
					// on the fold while it's partly folded, so no card spans the crease.
					FoldGrid(columns: listWidth >= WideLayout.twoColumnMinWidth ? 2 : 1, spacing: 12, fold: fold) {
						ForEach(devices, id: \.id) { device in
							Button { onSelect(device) } label: {
								DeviceCard(
									device: device,
									signedIn: isSignedIn(device),
									removing: device.id == removingDeviceId,
									connectionSnapshot: connectionSnapshot(for: device.id),
									onConfigStorageIssue: onConfigStorageIssue
								)
							}
							.buttonStyle(.plain)
							.disabled(removingDeviceId != nil)
							.contextMenu {
								if removingDeviceId == nil {
									Button(RemoveUmbrel.action, systemImage: "trash", role: .destructive) {
										confirmingRemoval = device
									}
								}
							}
						}
					}
					.trackingFold($fold)
					.onGeometryChange(for: CGFloat.self) { $0.size.width } action: { listWidth = $0 }
				}
				.padding(.horizontal, Theme.contentInset)
				.padding(.top, 12)
				.padding(.bottom, 32)
			}
		}
	}

	private func isSignedIn(_ device: SavedDevice) -> Bool {
		switch Keychain.readSession(deviceId: device.id) {
		case .found, .unavailable: true
		case .missing, .invalid: false
		}
	}

	private func connectionSnapshot(for deviceId: String) -> Binding<DeviceConnectionSnapshot> {
		Binding(
			get: { connectionSnapshots[deviceId] ?? .unverified },
			set: { connectionSnapshots[deviceId] = $0 }
		)
	}
}

// One device row: the device's wallpaper (dimmed) behind its render, name and status.
private struct DeviceCard: View {
	let device: SavedDevice
	let signedIn: Bool
	let removing: Bool
	let onConfigStorageIssue: (Config.StorageIssue) -> Void
	@Binding private var connectionSnapshot: DeviceConnectionSnapshot

	@Environment(\.scenePhase) private var scenePhase
	@Environment(\.dynamicTypeSize) private var dynamicTypeSize
	@State private var userName: String?
	@State private var wallpaper: UIImage?
	@State private var sessionAvailable: Bool
	@State private var showsConnectionProgress = false

	init(
		device: SavedDevice,
		signedIn: Bool,
		removing: Bool,
		connectionSnapshot: Binding<DeviceConnectionSnapshot>,
		onConfigStorageIssue: @escaping (Config.StorageIssue) -> Void
	) {
		self.device = device
		self.signedIn = signedIn
		self.removing = removing
		self.onConfigStorageIssue = onConfigStorageIssue
		_connectionSnapshot = connectionSnapshot
		_userName = State(initialValue: device.userName)
		_sessionAvailable = State(initialValue: signedIn)
	}

	var body: some View {
		HStack(spacing: 16) {
			UmbrelDeviceRender(model: device.model, placement: .deviceRow)
				.shadow(color: .black.opacity(0.16), radius: 8, y: 8)

			VStack(alignment: .leading, spacing: 4) {
				let owner = Text(userName.map { "\($0)\u{2019}s " } ?? "").foregroundStyle(.white)
				let model = Text(device.model ?? device.name).foregroundStyle(.white.opacity(0.7))
				Text("\(owner)\(model)")
					.font(.title3.weight(.semibold))
					.lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
					.truncationMode(.tail)

				statusLine
			}
			Spacer(minLength: 0)
		}
		.padding(.horizontal, 24)
		.frame(maxWidth: .infinity, minHeight: 147, alignment: .leading)
		.background(cardBackground)
		.clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
		// The wallpaper's scaledToFill overflows the card; clipShape trims the drawing
		// but not the hit area, so without this the tap target is wallpaper-sized
		.contentShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
		.glassGlint(in: RoundedRectangle(cornerRadius: 24, style: .continuous))
		.task(id: scenePhase) {
			guard scenePhase == .active else { return }
			// Restore the cached wallpaper first, even when offline.
			if let id = device.wallpaperId {
				if let cached = await WallpaperStore.shared.cachedCard(id: id, hash: device.wallpaperHash) {
					withAnimation(.easeOut(duration: 0.2)) { wallpaper = cached }
				}
			}
			// Then refresh name + wallpaper from the device if it's reachable, and persist
			// them so this card still renders correctly next launch and offline.
			guard sessionAvailable else { return }
			guard !connectionSnapshot.isFresh() else { return }
			let sessionRead = Keychain.readSession(deviceId: device.id)
			guard let session = sessionRead.session else {
				switch sessionRead {
				case .missing, .invalid:
					sessionAvailable = false
				case .found, .unavailable:
					connectionSnapshot = DeviceConnectionSnapshot(
						state: .unavailable,
						checkedAt: Date()
					)
				}
				return
			}
			let target = device.nativeTarget
			guard let info = try? await Umbreld.user(target: target, session: session) else {
				// A 401 during the request can definitively remove the session. Re-read
				// instead of misreporting that signed-out state as an offline Umbrel.
				switch Keychain.readSession(deviceId: device.id) {
				case .missing, .invalid:
					sessionAvailable = false
				case .found, .unavailable:
					connectionSnapshot = DeviceConnectionSnapshot(
						state: .unavailable,
						checkedAt: Date()
					)
				}
				return
			}
			sessionAvailable = true
			connectionSnapshot = DeviceConnectionSnapshot(
				state: .connected,
				checkedAt: Date()
			)
			userName = info.name
			if let loaded = await WallpaperStore.shared.loadCard(
				id: info.wallpaper.id,
				hash: info.wallpaper.hash,
				target: target
			) {
				withAnimation(.easeOut(duration: 0.2)) { wallpaper = loaded }
			}
			let result = Config.load()
			if let issue = result.issue {
				onConfigStorageIssue(issue)
				return
			}
			var config = result.config
			do {
				try config.update(id: device.id) {
					$0.saveAccountProfile(
						accountId: info.userId,
						name: info.name,
						wallpaperId: info.wallpaper.id,
						wallpaperBrandColorHsl: info.wallpaper.brandColorHsl,
						wallpaperHash: info.wallpaper.hash,
						role: info.role
					)
				}
			} catch {
				onConfigStorageIssue((error as? Config.StorageIssue) ?? .saveFailed)
			}
		}
		.task(id: sessionAvailable && connectionSnapshot.state == .unverified) {
			showsConnectionProgress = false
			guard sessionAvailable, connectionSnapshot.state == .unverified else { return }
			try? await Task.sleep(for: .milliseconds(400))
			guard !Task.isCancelled, sessionAvailable,
				connectionSnapshot.state == .unverified
			else { return }
			showsConnectionProgress = true
		}
		.onChange(of: signedIn) { _, signedIn in
			sessionAvailable = signedIn
		}
	}

	private var statusLine: some View {
		HStack(spacing: 4) {
			if removing {
				ProgressView()
					.controlSize(.small)
					.tint(.white.opacity(0.7))
				Text("Removing…")
			} else if !sessionAvailable {
				StatusDot(color: Theme.gray)
				Text("Signed out")
			} else if connectionSnapshot.state == .unverified {
				ProgressView()
					.controlSize(.small)
					.tint(.white.opacity(0.7))
					.opacity(showsConnectionProgress ? 1 : 0)
					.accessibilityLabel("Checking connection")
					.accessibilityHidden(!showsConnectionProgress)
			} else if connectionSnapshot.state == .connected {
				StatusDot(color: Theme.online)
				Text("Connected")
			} else {
				StatusDot(color: Theme.gray)
				Text("Offline")
			}
			// The host tells apart Umbrels that share an owner and model. It stays on the
			// status line and gives way to the status by truncating in the middle.
			Group {
				Text("\u{00B7}")
				Text(device.host)
					.truncationMode(.middle)
					.layoutPriority(-1)
			}
			.foregroundStyle(.white.opacity(0.7))
		}
		.lineLimit(1)
		.frame(minHeight: 16, alignment: .leading)
		.font(.footnote.weight(.medium))
		.foregroundStyle(.white)
	}

	private var cardBackground: some View {
		return ZStack {
			Color(hex: 0x1C1C1C)
			if let wallpaper {
				Image(uiImage: wallpaper)
					.resizable()
					.scaledToFill()
					.transition(.opacity)
			}
			Color.black.opacity(0.2)
		}
		.clipped()
	}
}
