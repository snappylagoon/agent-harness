import type { Messages } from "@lingui/core";
export const messages: Messages = {
  "app.approvals.claimedBy": [
    "Claimed by ",
    [
      "name"
    ]
  ],
  "app.approvals.claimedByMe": [
    "Claimed by you"
  ],
  "app.browserConsent.approved": [
    "Approved"
  ],
  "app.browserConsent.cancel": [
    "Back to editing"
  ],
  "app.browserConsent.confirm": [
    "Approve browser access"
  ],
  "app.browserConsent.duration": [
    "Expires after"
  ],
  "app.browserConsent.empty": [
    "No public-origin browser consent in this session."
  ],
  "app.browserConsent.expired": [
    "Expired"
  ],
  "app.browserConsent.expires": [
    "Expires: ",
    [
      "time"
    ]
  ],
  "app.browserConsent.help": [
    "Only a person with session Admin access can approve exact public origins. This controls a fresh visible page, not saved source execution."
  ],
  "app.browserConsent.invalid": [
    "Enter 1–16 distinct exact public HTTP(S) origins."
  ],
  "app.browserConsent.limits": [
    "Basic page actions do not provide trusted user activation or complete network isolation. Revocation prevents new actions; an action already in progress may still take effect. Page cleanup may remain pending."
  ],
  "app.browserConsent.list": [
    "Session browser consent"
  ],
  "app.browserConsent.loadDenyList": [
    "A deny list has no consent equivalent: it only refuses sites. Choose an allow list."
  ],
  "app.browserConsent.loadNothing": [
    "This allow list has no exact hosts to load: consent needs exact origins."
  ],
  "app.browserConsent.loadProfile": [
    "Load allow list into origins"
  ],
  "app.browserConsent.loadSkipped": [
    [
      "count",
      "plural",
      {
        "one": [
          "#",
          " wildcard pattern was skipped: consent needs exact origins"
        ],
        "other": [
          "#",
          " wildcard patterns were skipped: consent needs exact origins"
        ]
      }
    ]
  ],
  "app.browserConsent.loadTruncated": [
    [
      "count",
      "plural",
      {
        "one": [
          "#",
          " more was not loaded: a grant holds at most ",
          [
            "max"
          ],
          " origins"
        ],
        "other": [
          "#",
          " more were not loaded: a grant holds at most ",
          [
            "max"
          ],
          " origins"
        ]
      }
    ]
  ],
  "app.browserConsent.loading": [
    "Loading browser consent…"
  ],
  "app.browserConsent.minutes": [
    [
      "count",
      "plural",
      {
        "one": [
          "#",
          " minute"
        ],
        "other": [
          "#",
          " minutes"
        ]
      }
    ]
  ],
  "app.browserConsent.noScreenshots": [
    "Screenshots denied"
  ],
  "app.browserConsent.originHelp": [
    "One exact HTTP(S) origin per line, for example https://example.com. No paths, wildcards, credentials, localhost or private targets."
  ],
  "app.browserConsent.origins": [
    "Approved origins"
  ],
  "app.browserConsent.profile": [
    "Access profile"
  ],
  "app.browserConsent.profileNone": [
    "Choose a profile"
  ],
  "app.browserConsent.review": [
    "Review consent"
  ],
  "app.browserConsent.revoke": [
    "Revoke consent"
  ],
  "app.browserConsent.revoked": [
    "Revoked"
  ],
  "app.browserConsent.saving": [
    "Saving consent…"
  ],
  "app.browserConsent.screenshots": [
    "Allow viewport screenshots"
  ],
  "app.browserConsent.stale": [
    "Controller unavailable or changed"
  ],
  "app.browserConsent.tab": [
    "Browser consent"
  ],
  "app.browserConsent.unavailable": [
    "Native browser control is unavailable. New consent cannot be issued. Existing consent can still be revoked."
  ],
  "app.browserConsent.yesScreenshots": [
    "Screenshots allowed"
  ],
  "app.composer.add": [
    "Add"
  ],
  "app.composer.addFolder": [
    "Add folder…"
  ],
  "app.composer.attachFiles": [
    "Attach files…"
  ],
  "app.composer.attachments": [
    "Attachments"
  ],
  "app.composer.cancelEdit": [
    "Cancel edit"
  ],
  "app.composer.cancelEditTip": [
    "Cancel edit (Esc)"
  ],
  "app.composer.cancelSend": [
    "Cancel send"
  ],
  "app.composer.commands": [
    "Commands"
  ],
  "app.composer.dictationBackpressure": [
    "The speech engine could not keep up with the recording. Try again, or pick a faster model in Settings > Voice."
  ],
  "app.composer.dictationCancel": [
    "Cancel dictation"
  ],
  "app.composer.dictationCopied": [
    "The text was copied to the clipboard."
  ],
  "app.composer.dictationCopyFailed": [
    "The dictated text could not be copied to the clipboard."
  ],
  "app.composer.dictationDeviceLost": [
    "The microphone was disconnected. Nothing was inserted."
  ],
  "app.composer.dictationEngineFailed": [
    "Dictation could not start. Try again."
  ],
  "app.composer.dictationEngineStopped": [
    "The speech engine stopped. Try again, or pick a smaller model in Settings > Voice."
  ],
  "app.composer.dictationEngineStoppedCause": [
    "The speech engine stopped (",
    [
      "cause"
    ],
    "). Try again, or pick a smaller model in Settings > Voice. The log is speech/host.log in the app data folder."
  ],
  "app.composer.dictationInterim": [
    "Speech being recognised"
  ],
  "app.composer.dictationInterrupted": [
    "Dictation was interrupted. Nothing was inserted."
  ],
  "app.composer.dictationLevel": [
    "Microphone level"
  ],
  "app.composer.dictationMicDeniedLinux": [
    "The microphone is not available. Check that your sound server (PipeWire or PulseAudio) is running and that this app may use it."
  ],
  "app.composer.dictationMicDeniedMacos": [
    "The microphone is blocked. Allow this app in System Settings, Privacy and Security, Microphone."
  ],
  "app.composer.dictationMicDeniedWindows": [
    "The microphone is blocked. Allow microphone access for this app in Windows Settings, Privacy and security, Microphone."
  ],
  "app.composer.dictationModelMissing": [
    "The speech model is not downloaded yet."
  ],
  "app.composer.dictationNoSpeech": [
    "No speech was heard."
  ],
  "app.composer.dictationOpenSettings": [
    "Open settings"
  ],
  "app.composer.dictationPreparing": [
    "Preparing the microphone"
  ],
  "app.composer.dictationRemoteFailed": [
    "The remote speech service returned an error. Nothing was inserted."
  ],
  "app.composer.dictationRetry": [
    "Retry"
  ],
  "app.composer.dictationSetupConsent": [
    "Dictation: allow the remote speech model. Open Voice settings."
  ],
  "app.composer.dictationSetupDownloading": [
    "Dictation: the speech model is downloading, ",
    [
      "percent"
    ],
    "%. Open Voice settings."
  ],
  "app.composer.dictationSetupDownloadingUnknown": [
    "Dictation: the speech model is downloading. Open Voice settings."
  ],
  "app.composer.dictationSetupEngine": [
    "Dictation: the speech engine is not installed. Open Voice settings."
  ],
  "app.composer.dictationSetupFailed": [
    "Dictation: the speech model download failed. Open Voice settings."
  ],
  "app.composer.dictationSetupModel": [
    "Dictation: download the speech model. Open Voice settings."
  ],
  "app.composer.dictationStart": [
    "Start dictation"
  ],
  "app.composer.dictationStartTip": [
    "Dictate (",
    [
      "chord"
    ],
    ")"
  ],
  "app.composer.dictationStop": [
    "Stop dictation"
  ],
  "app.composer.dictationStopTip": [
    "Stop and insert the text (",
    [
      "chord"
    ],
    "); Esc cancels"
  ],
  "app.composer.dictationStopping": [
    "Transcribing"
  ],
  "app.composer.dictationTranscriptionFailed": [
    "The speech could not be turned into text."
  ],
  "app.composer.dictationUnavailableInsecure": [
    "The microphone needs a secure connection (HTTPS or localhost)."
  ],
  "app.composer.dictationUnavailableNoCapture": [
    "This app cannot capture the microphone here."
  ],
  "app.composer.dictationUnavailableNoEngine": [
    "No speech engine is available for this platform."
  ],
  "app.composer.dictationUnavailableUnsupportedPlatform": [
    "Dictation is not supported on this platform."
  ],
  "app.composer.editHint": [
    "Editing a queued message. Enter to save, Esc to cancel"
  ],
  "app.composer.files": [
    "Files to attach"
  ],
  "app.composer.inspectFile": [
    "Inspect ",
    [
      "name"
    ]
  ],
  "app.composer.loading": [
    "Loading"
  ],
  "app.composer.message": [
    "Message"
  ],
  "app.composer.pastedTextSize": [
    "Pasted text · ",
    [
      "size"
    ]
  ],
  "app.composer.queue": [
    "Queue message"
  ],
  "app.composer.queueHint": [
    "Enter to queue behind the running turn"
  ],
  "app.composer.queueTip": [
    "Queue (Enter)"
  ],
  "app.composer.removeAttachment": [
    "Remove attachment ",
    [
      "name"
    ]
  ],
  "app.composer.removeFile": [
    "Remove ",
    [
      "name"
    ]
  ],
  "app.composer.saveEdit": [
    "Save edit"
  ],
  "app.composer.saveEditTip": [
    "Save edit (Enter)"
  ],
  "app.composer.send": [
    "Send"
  ],
  "app.composer.sendHint": [
    "Ask anything, @ to mention, / for actions"
  ],
  "app.composer.sendTip": [
    "Send (Enter)"
  ],
  "app.composer.skills": [
    "Skills"
  ],
  "app.composer.stop": [
    "Stop"
  ],
  "app.composer.viewAttachments": [
    "View attachments"
  ],
  "app.composer.viewAttachmentsCount": [
    "View attachments (",
    [
      "count"
    ],
    ")"
  ],
  "app.format.bytes": [
    [
      "size"
    ],
    " B"
  ],
  "app.format.days": [
    [
      "count"
    ],
    "d"
  ],
  "app.format.hours": [
    [
      "count"
    ],
    "h"
  ],
  "app.format.kilobytes": [
    [
      "size"
    ],
    " KB"
  ],
  "app.format.megabytes": [
    [
      "size"
    ],
    " MB"
  ],
  "app.format.minutes": [
    [
      "count"
    ],
    "m"
  ],
  "app.format.months": [
    [
      "count"
    ],
    "mo"
  ],
  "app.format.now": [
    "now"
  ],
  "app.format.weeks": [
    [
      "count"
    ],
    "w"
  ],
  "app.format.years": [
    [
      "count"
    ],
    "y"
  ],
  "app.notifications.dismiss": [
    "Dismiss ",
    [
      "title"
    ]
  ],
  "app.notifications.empty": [
    "Nothing new."
  ],
  "app.notifications.list": [
    "Notification list"
  ],
  "app.notifications.markSeen": [
    "Mark all seen"
  ],
  "app.notifications.presenceTyping": [
    [
      "name"
    ],
    " is typing"
  ],
  "app.notifications.presenceTypingMany": [
    [
      "count",
      "plural",
      {
        "one": [
          "#",
          " person is typing"
        ],
        "other": [
          "#",
          " people are typing"
        ]
      }
    ]
  ],
  "app.notifications.presenceViewers": [
    [
      "count",
      "plural",
      {
        "one": [
          "#",
          " other person is viewing this chat"
        ],
        "other": [
          "#",
          " other people are viewing this chat"
        ]
      }
    ]
  ],
  "app.notifications.title": [
    "Notifications"
  ],
  "app.notifications.unseen": [
    "Notifications, ",
    [
      "count"
    ],
    " unseen"
  ],
  "app.projects.addFolder": [
    "Add folder"
  ],
  "app.projects.empty": [
    "Create a project to get started."
  ],
  "app.projects.list": [
    "Project list"
  ],
  "app.projects.loadFailed": [
    "Projects could not be loaded."
  ],
  "app.projects.loading": [
    "Loading projects..."
  ],
  "app.projects.manage": [
    "Manage projects"
  ],
  "app.projects.new": [
    "New project"
  ],
  "app.projects.repoCount": [
    [
      "count",
      "plural",
      {
        "one": [
          "#",
          " repo"
        ],
        "other": [
          "#",
          " repos"
        ]
      }
    ]
  ],
  "app.projects.select": [
    "Select a project"
  ],
  "app.projects.selected": [
    "Project: ",
    [
      "name"
    ]
  ],
  "app.projects.settings": [
    "Project settings"
  ],
  "app.projects.tasks": [
    "Tasks"
  ],
  "app.projects.tasksTitle": [
    "Project tasks"
  ],
  "app.projects.title": [
    "Projects"
  ],
  "app.settings.back": [
    "Back"
  ],
  "app.settings.backSessions": [
    "Back to sessions"
  ],
  "app.settings.english": [
    "English"
  ],
  "app.settings.language": [
    "Language"
  ],
  "app.settings.languageFailed": [
    "The selected language could not be loaded. English is available."
  ],
  "app.settings.languageHelp": [
    "Choose the language of this app. System uses your device language when supported, otherwise English."
  ],
  "app.settings.languageLoading": [
    "Loading language…"
  ],
  "app.settings.noMatch": [
    "No settings match ",
    [
      "query"
    ],
    "."
  ],
  "app.settings.pseudo": [
    "Pseudo (development only)"
  ],
  "app.settings.search": [
    "Search settings"
  ],
  "app.settings.system": [
    "System"
  ],
  "app.settings.title": [
    "Settings"
  ],
  "app.shell.chats": [
    "Chats"
  ],
  "app.shell.home": [
    "Home"
  ],
  "app.shell.iconsOnly": [
    "Icons only, ",
    [
      "pixels"
    ],
    " pixels"
  ],
  "app.shell.labelsShown": [
    "Labels shown, ",
    [
      "pixels"
    ],
    " pixels"
  ],
  "app.shell.navigation": [
    "Shell"
  ],
  "app.shell.newOrchestratorPickProject": [
    "Choose a project to start an orchestrator session"
  ],
  "app.shell.newOrchestratorSession": [
    "New orchestrator session"
  ],
  "app.shell.newSession": [
    "New session"
  ],
  "app.shell.projects": [
    "Projects"
  ],
  "app.shell.resize": [
    "Resize shell navigation"
  ],
  "app.shell.settings": [
    "Settings"
  ],
  "app.sidebar.main": [
    "Main"
  ],
  "app.sidebar.options": [
    "Options"
  ],
  "app.sidebar.search": [
    "Search"
  ],
  "app.sidebar.searchSessions": [
    "Search session list"
  ],
  "app.sidebar.selectProjectHint": [
    "Select a project, or create one, to see its chats."
  ],
  "app.voice.actionFailed": [
    "The host refused the request. Try again."
  ],
  "app.voice.allow": [
    "Allow audio to go to this model"
  ],
  "app.voice.availabilityTitle": [
    "Availability"
  ],
  "app.voice.availableNative": [
    "Dictation is available (native capture)."
  ],
  "app.voice.availableWeb": [
    "Dictation is available (web capture)."
  ],
  "app.voice.cancel": [
    "Cancel download"
  ],
  "app.voice.checking": [
    "Checking what this device can do."
  ],
  "app.voice.consentBody": [
    "With a local model, speech is recognised on this device and no audio leaves it. The only network call is downloading that model, and only after you press Download. Audio goes to a remote model only after you allow that model here. Nothing is recorded before you press the microphone button."
  ],
  "app.voice.consentTitle": [
    "Privacy"
  ],
  "app.voice.destinationLocal": [
    "Your audio stays on this device."
  ],
  "app.voice.destinationRemote": [
    "Your audio goes to ",
    [
      "address"
    ],
    ", which is not on this device."
  ],
  "app.voice.destinationRemoteNeedsConsent": [
    "Your audio goes to ",
    [
      "address"
    ],
    ", which is not on this device. Nothing is sent until you allow it."
  ],
  "app.voice.download": [
    "Download (",
    [
      "size"
    ],
    ")"
  ],
  "app.voice.early": [
    "Early transcription"
  ],
  "app.voice.earlyAuto": [
    "Automatic"
  ],
  "app.voice.earlyHelp": [
    "Starts to transcribe a phrase before you stop, so the text appears sooner. Local models only: a remote model never does this. A change applies to the next dictation."
  ],
  "app.voice.earlyOff": [
    "Off"
  ],
  "app.voice.failedChecksum": [
    "The downloaded file did not match its checksum, so it was discarded. Try again."
  ],
  "app.voice.failedDiskFull": [
    "There is not enough free disk space for the model."
  ],
  "app.voice.failedNetwork": [
    "The download failed. Check your connection and try again."
  ],
  "app.voice.failedUnknown": [
    "The download failed. Try again."
  ],
  "app.voice.hostUnavailable": [
    "The host cannot dictate on this device: ",
    [
      "reason"
    ]
  ],
  "app.voice.hostUnavailableNoReason": [
    "The host cannot dictate on this device."
  ],
  "app.voice.language": [
    "Language"
  ],
  "app.voice.languageAuto": [
    "Automatic"
  ],
  "app.voice.languageHelp": [
    "The language you speak. Automatic lets the engine detect it. A change applies to the next dictation."
  ],
  "app.voice.liveText": [
    "Insert text while speaking"
  ],
  "app.voice.liveTextHelp": [
    "Each phrase appears in the message box when it is recognised. Off: the text appears when you stop."
  ],
  "app.voice.micGuidanceTitle": [
    "If the microphone is blocked"
  ],
  "app.voice.microphone": [
    "Microphone"
  ],
  "app.voice.microphoneDefault": [
    "System default"
  ],
  "app.voice.microphoneHelp": [
    "Listing the microphones does not ask for permission. A change applies to the next dictation."
  ],
  "app.voice.microphoneMissing": [
    "Saved microphone (not connected)"
  ],
  "app.voice.microphoneNumbered": [
    "Microphone ",
    [
      "number"
    ]
  ],
  "app.voice.modelDownloading": [
    "Downloading the model, ",
    [
      "percent"
    ],
    "%"
  ],
  "app.voice.modelLicence": [
    "Licence"
  ],
  "app.voice.modelName": [
    "Model"
  ],
  "app.voice.modelNotDownloaded": [
    "The model is not downloaded yet."
  ],
  "app.voice.modelReady": [
    "The model is downloaded and ready."
  ],
  "app.voice.modelSize": [
    "Size"
  ],
  "app.voice.modelSource": [
    "Source"
  ],
  "app.voice.modelTitle": [
    "Speech model"
  ],
  "app.voice.preferencesTitle": [
    "Preferences"
  ],
  "app.voice.retry": [
    "Retry download"
  ],
  "app.voice.shortcut": [
    "Shortcut (",
    [
      "chord"
    ],
    ")"
  ],
  "app.voice.shortcutAuto": [
    "Tap to start and stop, hold to talk"
  ],
  "app.voice.shortcutPushToTalk": [
    "Hold to talk, release to stop"
  ],
  "app.voice.shortcutToggle": [
    "Tap to start, tap again to stop"
  ],
  "app.voice.statusFailed": [
    "The host did not answer, so this page cannot say whether dictation is available."
  ],
  "app.voice.title": [
    "Voice"
  ],
  "app.voice.transcriptionModel": [
    "Transcription model"
  ],
  "app.voice.transcriptionModelHelp": [
    "Local models run on this device. A change applies to the next dictation."
  ],
  "app.voice.transcriptionModelsFailed": [
    "The host did not list its transcription models: ",
    [
      "reason"
    ]
  ],
  "app.voice.transcriptionModelsLoading": [
    "Asking the host for its transcription models."
  ],
  "app.voice.transcriptionModelsNone": [
    "The host has no transcription models available."
  ],
  "app.voice.transcriptionTitle": [
    "Transcription model"
  ],
  "app.voice.transcriptionUnavailable": [
    [
      "name"
    ],
    " (unavailable)"
  ],
  "app.voice.vad": [
    "Speech detector"
  ],
  "app.voice.vadAdaptive": [
    "Adapts to room noise"
  ],
  "app.voice.vadEnergy": [
    "Fixed level"
  ],
  "app.voice.vadHelp": [
    "How the app tells speech from silence. A change applies to the next dictation."
  ],
  "app.voice.withdraw": [
    "Withdraw permission"
  ],
  "common.actions.cancel": [
    "Cancel"
  ],
  "common.greeting.hello": [
    "Hello, ",
    [
      "name"
    ]
  ],
  "common.items.count": [
    [
      "count",
      "plural",
      {
        "one": [
          "#",
          " item"
        ],
        "other": [
          "#",
          " items"
        ]
      }
    ]
  ]
};
