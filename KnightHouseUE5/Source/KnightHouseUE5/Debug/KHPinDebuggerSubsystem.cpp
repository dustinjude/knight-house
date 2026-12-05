#include "KHPinDebuggerSubsystem.h"

#include "KHPinDebuggerSettings.h"
#include "KnightHouseUE5.h"

#include "Async/Async.h"
#include "Camera/PlayerCameraManager.h"
#include "Components/PrimitiveComponent.h"
#include "Dom/JsonObject.h"
#include "Engine/Engine.h"
#include "Engine/GameInstance.h"
#include "Engine/GameViewportClient.h"
#include "Engine/World.h"
#include "Framework/Application/IInputProcessor.h"
#include "Framework/Application/SlateApplication.h"
#include "GameFramework/Pawn.h"
#include "GameFramework/PlayerController.h"
#include "HAL/IConsoleManager.h"
#include "IImageWrapper.h"
#include "IImageWrapperModule.h"
#include "IWebSocket.h"
#include "ImageUtils.h"
#include "Kismet/GameplayStatics.h"
#include "Materials/MaterialInterface.h"
#include "Misc/App.h"
#include "Misc/Base64.h"
#include "Misc/EngineVersion.h"
#include "Modules/ModuleManager.h"
#include "Policies/CondensedJsonPrintPolicy.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include "UnrealClient.h"
#include "WebSocketsModule.h"

namespace
{
	constexpr int32 KHPinProtocol = 1;
	constexpr float KHPickTraceDistance = 1000000.f; // 10 km: enough to pin the skyline from the cul-de-sac

	using FKHJsonWriter = TJsonWriter<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>;
	using FKHJsonWriterFactory = TJsonWriterFactory<TCHAR, TCondensedJsonPrintPolicy<TCHAR>>;

	void WriteVector(FKHJsonWriter& Writer, const TCHAR* Name, const FVector& V)
	{
		Writer.WriteArrayStart(Name);
		Writer.WriteValue(V.X);
		Writer.WriteValue(V.Y);
		Writer.WriteValue(V.Z);
		Writer.WriteArrayEnd();
	}

	// Rotations travel as [pitch, yaw, roll] in degrees.
	void WriteRotator(FKHJsonWriter& Writer, const TCHAR* Name, const FRotator& R)
	{
		Writer.WriteArrayStart(Name);
		Writer.WriteValue(R.Pitch);
		Writer.WriteValue(R.Yaw);
		Writer.WriteValue(R.Roll);
		Writer.WriteArrayEnd();
	}

	bool ReadTriple(const TSharedPtr<FJsonObject>& Obj, const TCHAR* Name, double& A, double& B, double& C)
	{
		const TArray<TSharedPtr<FJsonValue>>* Values = nullptr;
		if (!Obj.IsValid() || !Obj->TryGetArrayField(Name, Values) || Values->Num() < 3)
		{
			return false;
		}
		return (*Values)[0]->TryGetNumber(A) && (*Values)[1]->TryGetNumber(B) && (*Values)[2]->TryGetNumber(C);
	}

	FAutoConsoleCommandWithWorldAndArgs GGotoPinCommand(
		TEXT("KH.Pin.Goto"),
		TEXT("KH.Pin.Goto KH-PIN-101: move to a pin's camera pose and lighting preset, then pause."),
		FConsoleCommandWithWorldAndArgsDelegate::CreateLambda([](const TArray<FString>& Args, UWorld* World)
		{
			UGameInstance* GameInstance = World ? World->GetGameInstance() : nullptr;
			UKHPinDebuggerSubsystem* Pins = GameInstance ? GameInstance->GetSubsystem<UKHPinDebuggerSubsystem>() : nullptr;
			if (Pins && Args.Num() == 1)
			{
				Pins->RequestGotoPin(Args[0]);
			}
			else
			{
				UE_LOG(LogKnightHouse, Warning, TEXT("Usage: KH.Pin.Goto KH-PIN-101 (pin debugger must be enabled)"));
			}
		}));
}

/**
 * Records raw device input for the replay log without consuming it. Sits in front of Slate, so
 * it sees keyboard, mouse and gamepad no matter which Enhanced Input contexts are active.
 */
class FKHInputTap : public IInputProcessor
{
public:
	struct FEdge
	{
		FKey Key;
		bool bDown = false;
	};

	TSet<FKey> Held;
	TMap<FKey, float> Axes;
	TArray<FEdge> Edges;
	FVector2D MouseDelta = FVector2D::ZeroVector;

	virtual void Tick(const float DeltaTime, FSlateApplication& SlateApp, TSharedRef<ICursor> Cursor) override {}

	virtual bool HandleKeyDownEvent(FSlateApplication& SlateApp, const FKeyEvent& Event) override
	{
		if (!Event.IsRepeat()) { Press(Event.GetKey()); }
		return false;
	}
	virtual bool HandleKeyUpEvent(FSlateApplication& SlateApp, const FKeyEvent& Event) override
	{
		Release(Event.GetKey());
		return false;
	}
	virtual bool HandleAnalogInputEvent(FSlateApplication& SlateApp, const FAnalogInputEvent& Event) override
	{
		Axes.Add(Event.GetKey(), Event.GetAnalogValue());
		return false;
	}
	virtual bool HandleMouseMoveEvent(FSlateApplication& SlateApp, const FPointerEvent& Event) override
	{
		MouseDelta += Event.GetCursorDelta();
		return false;
	}
	virtual bool HandleMouseButtonDownEvent(FSlateApplication& SlateApp, const FPointerEvent& Event) override
	{
		Press(Event.GetEffectingButton());
		return false;
	}
	virtual bool HandleMouseButtonUpEvent(FSlateApplication& SlateApp, const FPointerEvent& Event) override
	{
		Release(Event.GetEffectingButton());
		return false;
	}
	virtual const TCHAR* GetDebugName() const override { return TEXT("KHInputTap"); }

	/** Edges and mouse motion are per-sample; held keys and stick positions persist. */
	void EndSample()
	{
		Edges.Reset();
		MouseDelta = FVector2D::ZeroVector;
	}

private:
	void Press(const FKey& Key)
	{
		Held.Add(Key);
		Edges.Add({ Key, true });
	}
	void Release(const FKey& Key)
	{
		Held.Remove(Key);
		Edges.Add({ Key, false });
	}
};

bool UKHPinDebuggerSubsystem::ShouldCreateSubsystem(UObject* Outer) const
{
#if UE_BUILD_SHIPPING
	return false;
#else
	return !IsRunningDedicatedServer() && GetDefault<UKHPinDebuggerSettings>()->bEnabled;
#endif
}

void UKHPinDebuggerSubsystem::Initialize(FSubsystemCollectionBase& Collection)
{
	Super::Initialize(Collection);

	// Loaded here, on the game thread, because frames are encoded on a worker thread.
	ImageWrapperModule = &FModuleManager::LoadModuleChecked<IImageWrapperModule>(TEXT("ImageWrapper"));
	FModuleManager::LoadModuleChecked<FWebSocketsModule>(TEXT("WebSockets"));

	if (FSlateApplication::IsInitialized())
	{
		InputTap = MakeShared<FKHInputTap>();
		FSlateApplication::Get().RegisterInputPreProcessor(InputTap);
	}

	// While this is bound the engine hands screenshots to us instead of writing files, so the
	// normal "Screenshot" console command is diverted in builds where the pin debugger is on.
	ScreenshotHandle = UGameViewportClient::OnScreenshotCaptured().AddUObject(this, &UKHPinDebuggerSubsystem::OnScreenshotCaptured);

	Connect();
}

void UKHPinDebuggerSubsystem::Deinitialize()
{
	UGameViewportClient::OnScreenshotCaptured().Remove(ScreenshotHandle);
	if (InputTap.IsValid() && FSlateApplication::IsInitialized())
	{
		FSlateApplication::Get().UnregisterInputPreProcessor(InputTap);
	}
	InputTap.Reset();
	if (Socket.IsValid())
	{
		Socket->OnConnected().Clear();
		Socket->OnConnectionError().Clear();
		Socket->OnClosed().Clear();
		Socket->OnMessage().Clear();
		Socket->Close();
		Socket.Reset();
	}
	Super::Deinitialize();
}

UWorld* UKHPinDebuggerSubsystem::GetTickableGameObjectWorld() const
{
	const UGameInstance* GameInstance = GetGameInstance();
	return GameInstance ? GameInstance->GetWorld() : nullptr;
}

TStatId UKHPinDebuggerSubsystem::GetStatId() const
{
	RETURN_QUICK_DECLARE_CYCLE_STAT(UKHPinDebuggerSubsystem, STATGROUP_Tickables);
}

void UKHPinDebuggerSubsystem::Connect()
{
	const UKHPinDebuggerSettings* Settings = GetDefault<UKHPinDebuggerSettings>();
	Socket = FWebSocketsModule::Get().CreateWebSocket(Settings->HarnessUrl, TEXT("ws"));

	TWeakObjectPtr<UKHPinDebuggerSubsystem> WeakThis(this);
	Socket->OnConnected().AddLambda([WeakThis]()
	{
		if (UKHPinDebuggerSubsystem* Self = WeakThis.Get())
		{
			UE_LOG(LogKnightHouse, Log, TEXT("Pin debugger: connected to harness"));
			Self->SendHello();
		}
	});
	Socket->OnMessage().AddLambda([WeakThis](const FString& Text)
	{
		if (UKHPinDebuggerSubsystem* Self = WeakThis.Get()) { Self->HandleMessage(Text); }
	});
	// The harness is optional: if it is not running, retry quietly every few seconds.
	Socket->OnConnectionError().AddLambda([WeakThis](const FString& Error)
	{
		if (UKHPinDebuggerSubsystem* Self = WeakThis.Get()) { Self->ReconnectCountdown = 5.f; }
	});
	Socket->OnClosed().AddLambda([WeakThis](int32 Code, const FString& Reason, bool bWasClean)
	{
		if (UKHPinDebuggerSubsystem* Self = WeakThis.Get())
		{
			UE_LOG(LogKnightHouse, Log, TEXT("Pin debugger: harness connection closed (%d %s)"), Code, *Reason);
			Self->ReconnectCountdown = 5.f;
		}
	});
	Socket->Connect();
}

void UKHPinDebuggerSubsystem::SendText(const FString& Text)
{
	if (Socket.IsValid() && Socket->IsConnected())
	{
		Socket->Send(Text);
	}
}

void UKHPinDebuggerSubsystem::Tick(float DeltaTime)
{
	UWorld* World = GetTickableGameObjectWorld();
	if (!World || !World->IsGameWorld())
	{
		return;
	}

	if (!Socket.IsValid() || !Socket->IsConnected())
	{
		if (ReconnectCountdown > 0.f)
		{
			ReconnectCountdown -= FApp::GetDeltaTime();
			if (ReconnectCountdown <= 0.f) { Connect(); }
		}
		return;
	}

	// One exact frame of the frozen moment right after a pause or a restore.
	if (bSendFrameNow)
	{
		bSendFrameNow = false;
		RequestFrame();
	}

	// While paused nothing is streamed, so the harness keeps the 30 s that led up to the pause.
	if (World->IsPaused())
	{
		return;
	}

	const UKHPinDebuggerSettings* Settings = GetDefault<UKHPinDebuggerSettings>();
	const float RealDelta = FApp::GetDeltaTime();

	SampleAccumulator += RealDelta;
	const float SampleInterval = 1.f / FMath::Max(1, Settings->SampleHz);
	if (SampleAccumulator >= SampleInterval)
	{
		SampleAccumulator = FMath::Fmod(SampleAccumulator, SampleInterval);
		SendSample();
	}

	FrameAccumulator += RealDelta;
	const float FrameInterval = 1.f / FMath::Max(1, Settings->FrameHz);
	if (FrameAccumulator >= FrameInterval)
	{
		FrameAccumulator = FMath::Fmod(FrameAccumulator, FrameInterval);
		RequestFrame();
	}
}

void UKHPinDebuggerSubsystem::SendHello()
{
	const UWorld* World = GetTickableGameObjectWorld();
	FString Out;
	const TSharedRef<FKHJsonWriter> Writer = FKHJsonWriterFactory::Create(&Out);
	Writer->WriteObjectStart();
	Writer->WriteValue(TEXT("type"), TEXT("hello"));
	Writer->WriteValue(TEXT("protocol"), KHPinProtocol);
	Writer->WriteValue(TEXT("engine"), FEngineVersion::Current().ToString());
	Writer->WriteValue(TEXT("build"), FString(FApp::GetBuildVersion()));
	Writer->WriteValue(TEXT("map"), World ? UGameplayStatics::GetCurrentLevelName(World) : FString());
	Writer->WriteObjectEnd();
	Writer->Close();
	SendText(Out);
}

void UKHPinDebuggerSubsystem::ReportDelta(FName Kind, FName Subject, FName Target, float Delta)
{
	if (PendingDeltas.Num() < 256) // a runaway caller must not grow one sample without bound
	{
		PendingDeltas.Add({ Kind, Subject, Target, Delta });
	}
}

void UKHPinDebuggerSubsystem::SendSample()
{
	UWorld* World = GetTickableGameObjectWorld();
	UGameInstance* GameInstance = GetGameInstance();
	APlayerController* PC = GameInstance ? GameInstance->GetFirstLocalPlayerController() : nullptr;
	if (!World || !PC)
	{
		return;
	}

	FString Out;
	const TSharedRef<FKHJsonWriter> Writer = FKHJsonWriterFactory::Create(&Out);
	Writer->WriteObjectStart();
	Writer->WriteValue(TEXT("type"), TEXT("sample"));
	Writer->WriteValue(TEXT("t"), World->GetTimeSeconds());

	if (const APlayerCameraManager* Camera = PC->PlayerCameraManager)
	{
		Writer->WriteObjectStart(TEXT("camera"));
		WriteVector(*Writer, TEXT("loc"), Camera->GetCameraLocation());
		WriteRotator(*Writer, TEXT("rot"), Camera->GetCameraRotation());
		Writer->WriteValue(TEXT("fov"), Camera->GetFOVAngle());
		Writer->WriteObjectEnd();
	}

	if (const APawn* Pawn = PC->GetPawn())
	{
		Writer->WriteObjectStart(TEXT("player"));
		WriteVector(*Writer, TEXT("loc"), Pawn->GetActorLocation());
		WriteRotator(*Writer, TEXT("rot"), Pawn->GetActorRotation());
		WriteVector(*Writer, TEXT("vel"), Pawn->GetVelocity());
		Writer->WriteObjectEnd();
	}

	Writer->WriteObjectStart(TEXT("input"));
	Writer->WriteObjectStart(TEXT("axes"));
	if (InputTap.IsValid())
	{
		for (const TPair<FKey, float>& Axis : InputTap->Axes)
		{
			if (!FMath::IsNearlyZero(Axis.Value, 0.01f)) { Writer->WriteValue(Axis.Key.ToString(), Axis.Value); }
		}
		if (!InputTap->MouseDelta.IsNearlyZero())
		{
			Writer->WriteValue(TEXT("MouseX"), InputTap->MouseDelta.X);
			Writer->WriteValue(TEXT("MouseY"), InputTap->MouseDelta.Y);
		}
	}
	Writer->WriteObjectEnd();
	Writer->WriteArrayStart(TEXT("keys"));
	if (InputTap.IsValid())
	{
		for (const FKey& Key : InputTap->Held) { Writer->WriteValue(Key.ToString()); }
	}
	Writer->WriteArrayEnd();
	Writer->WriteArrayStart(TEXT("events"));
	if (InputTap.IsValid())
	{
		for (const FKHInputTap::FEdge& Edge : InputTap->Edges)
		{
			Writer->WriteObjectStart();
			Writer->WriteValue(TEXT("key"), Edge.Key.ToString());
			Writer->WriteValue(TEXT("event"), FString(Edge.bDown ? TEXT("down") : TEXT("up")));
			Writer->WriteObjectEnd();
		}
		InputTap->EndSample();
	}
	Writer->WriteArrayEnd();
	Writer->WriteObjectEnd(); // input

	Writer->WriteValue(TEXT("lightingPreset"), LightingPreset.IsNone() ? FString() : LightingPreset.ToString());

	Writer->WriteArrayStart(TEXT("deltas"));
	for (const FKHPendingDelta& Delta : PendingDeltas)
	{
		Writer->WriteObjectStart();
		Writer->WriteValue(TEXT("kind"), Delta.Kind.ToString());
		Writer->WriteValue(TEXT("subject"), Delta.Subject.IsNone() ? FString() : Delta.Subject.ToString());
		Writer->WriteValue(TEXT("target"), Delta.Target.IsNone() ? FString() : Delta.Target.ToString());
		Writer->WriteValue(TEXT("delta"), Delta.Delta);
		Writer->WriteObjectEnd();
	}
	Writer->WriteArrayEnd();
	PendingDeltas.Reset();

	Writer->WriteObjectEnd();
	Writer->Close();
	SendText(Out);
}

void UKHPinDebuggerSubsystem::RequestFrame()
{
	// Skip a beat rather than queue up if the previous frame is still being encoded.
	if (bFrameRequested || bEncodingFrame)
	{
		return;
	}
	bFrameRequested = true;
	FScreenshotRequest::RequestScreenshot(/*bInShowUI*/ false);
}

void UKHPinDebuggerSubsystem::OnScreenshotCaptured(int32 Width, int32 Height, const TArray<FColor>& Pixels)
{
	if (!bFrameRequested || Width <= 0 || Height <= 0 || Pixels.Num() != Width * Height)
	{
		return;
	}
	bFrameRequested = false;
	bEncodingFrame = true;

	const UKHPinDebuggerSettings* Settings = GetDefault<UKHPinDebuggerSettings>();
	const int32 OutWidth = FMath::Min(Width, Settings->FrameWidth);
	const int32 OutHeight = FMath::Max(1, FMath::RoundToInt32(static_cast<float>(Height) * OutWidth / Width));
	const int32 Quality = Settings->JpegQuality;
	const UWorld* World = GetTickableGameObjectWorld();
	const double GameTime = World ? World->GetTimeSeconds() : 0.0;
	IImageWrapperModule* Wrappers = ImageWrapperModule;
	TWeakObjectPtr<UKHPinDebuggerSubsystem> WeakThis(this);

	// Resize + JPEG off the game thread; only the socket send comes back.
	Async(EAsyncExecution::ThreadPool, [WeakThis, Wrappers, Source = Pixels, Width, Height, OutWidth, OutHeight, Quality, GameTime]()
	{
		TArray<FColor> Small;
		if (OutWidth == Width)
		{
			Small = Source;
		}
		else
		{
			Small.SetNumUninitialized(OutWidth * OutHeight);
			FImageUtils::ImageResize(Width, Height, Source, OutWidth, OutHeight, Small, /*bLinearSpace*/ false);
		}

		FString Message;
		const TSharedPtr<IImageWrapper> Jpeg = Wrappers->CreateImageWrapper(EImageFormat::JPEG);
		if (Jpeg.IsValid() && Jpeg->SetRaw(Small.GetData(), Small.Num() * sizeof(FColor), OutWidth, OutHeight, ERGBFormat::BGRA, 8))
		{
			const TArray64<uint8>& Bytes = Jpeg->GetCompressed(Quality);
			Message = FString::Printf(TEXT("{\"type\":\"frame\",\"t\":%.3f,\"mime\":\"image/jpeg\",\"w\":%d,\"h\":%d,\"data\":\""), GameTime, OutWidth, OutHeight);
			Message += FBase64::Encode(Bytes.GetData(), static_cast<uint32>(Bytes.Num()));
			Message += TEXT("\"}");
		}

		AsyncTask(ENamedThreads::GameThread, [WeakThis, Message = MoveTemp(Message)]()
		{
			if (UKHPinDebuggerSubsystem* Self = WeakThis.Get())
			{
				Self->bEncodingFrame = false;
				if (!Message.IsEmpty()) { Self->SendText(Message); }
			}
		});
	});
}

void UKHPinDebuggerSubsystem::HandleMessage(const FString& Text)
{
	TSharedPtr<FJsonObject> Message;
	if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Message) || !Message.IsValid())
	{
		return;
	}
	FString Type;
	Message->TryGetStringField(TEXT("type"), Type);

	if (Type == TEXT("setPaused"))
	{
		bool bPaused = false;
		Message->TryGetBoolField(TEXT("paused"), bPaused);
		HandleSetPaused(bPaused);
	}
	else if (Type == TEXT("pick"))
	{
		double RequestId = 0.0, U = 0.0, V = 0.0;
		Message->TryGetNumberField(TEXT("requestId"), RequestId);
		Message->TryGetNumberField(TEXT("u"), U);
		Message->TryGetNumberField(TEXT("v"), V);
		HandlePick(static_cast<int32>(RequestId), static_cast<float>(U), static_cast<float>(V));
	}
	else if (Type == TEXT("restore"))
	{
		HandleRestore(Message);
	}
	else if (Type == TEXT("error"))
	{
		FString Error;
		Message->TryGetStringField(TEXT("message"), Error);
		UE_LOG(LogKnightHouse, Warning, TEXT("Pin debugger: %s"), *Error);
	}
}

void UKHPinDebuggerSubsystem::HandleSetPaused(bool bPaused)
{
	UWorld* World = GetTickableGameObjectWorld();
	if (!World)
	{
		return;
	}
	if (bPaused && !World->IsPaused())
	{
		SendSample(); // the exact state being frozen
	}
	UGameplayStatics::SetGamePaused(World, bPaused);
	SendText(FString::Printf(TEXT("{\"type\":\"paused\",\"paused\":%s}"), World->IsPaused() ? TEXT("true") : TEXT("false")));
	bSendFrameNow = World->IsPaused();
}

void UKHPinDebuggerSubsystem::HandlePick(int32 RequestId, float U, float V)
{
	UWorld* World = GetTickableGameObjectWorld();
	UGameInstance* GameInstance = GetGameInstance();
	APlayerController* PC = GameInstance ? GameInstance->GetFirstLocalPlayerController() : nullptr;

	FHitResult Hit;
	bool bHit = false;
	if (World && PC)
	{
		int32 ViewX = 0, ViewY = 0;
		PC->GetViewportSize(ViewX, ViewY);
		FVector Origin, Direction;
		if (UGameplayStatics::DeprojectScreenToWorld(PC, FVector2D(U * ViewX, V * ViewY), Origin, Direction))
		{
			// Complex trace: the pin should land on the rendered triangle, not a simplified collision hull.
			FCollisionQueryParams Params(SCENE_QUERY_STAT(KHPinPick), /*bTraceComplex*/ true);
			Params.bReturnFaceIndex = true;
			bHit = World->LineTraceSingleByChannel(Hit, Origin, Origin + Direction * KHPickTraceDistance, ECC_Visibility, Params);
		}
	}

	FString Out;
	const TSharedRef<FKHJsonWriter> Writer = FKHJsonWriterFactory::Create(&Out);
	Writer->WriteObjectStart();
	Writer->WriteValue(TEXT("type"), TEXT("pickResult"));
	Writer->WriteValue(TEXT("requestId"), RequestId);
	Writer->WriteValue(TEXT("hit"), bHit);
	if (bHit)
	{
		WriteVector(*Writer, TEXT("location"), Hit.ImpactPoint);
		WriteVector(*Writer, TEXT("normal"), Hit.ImpactNormal);
		Writer->WriteValue(TEXT("distance"), Hit.Distance);
		if (const AActor* Actor = Hit.GetActor())
		{
			Writer->WriteValue(TEXT("actor"), Actor->GetActorNameOrLabel());
		}
		if (const UPrimitiveComponent* Component = Hit.GetComponent())
		{
			Writer->WriteValue(TEXT("component"), Component->GetName());
			int32 SectionIndex = 0;
			if (const UMaterialInterface* Material = Component->GetMaterialFromCollisionFaceIndex(Hit.FaceIndex, SectionIndex))
			{
				Writer->WriteValue(TEXT("material"), Material->GetName());
			}
		}
	}
	Writer->WriteObjectEnd();
	Writer->Close();
	SendText(Out);
}

void UKHPinDebuggerSubsystem::HandleRestore(const TSharedPtr<FJsonObject>& Message)
{
	UWorld* World = GetTickableGameObjectWorld();
	UGameInstance* GameInstance = GetGameInstance();
	APlayerController* PC = GameInstance ? GameInstance->GetFirstLocalPlayerController() : nullptr;
	if (!World || !PC)
	{
		return;
	}

	// Unpause for the move so the camera manager and streaming settle on the new location.
	UGameplayStatics::SetGamePaused(World, false);

	double X = 0.0, Y = 0.0, Z = 0.0;
	const TSharedPtr<FJsonObject>* Player = nullptr;
	if (APawn* Pawn = PC->GetPawn(); Pawn && Message->TryGetObjectField(TEXT("player"), Player))
	{
		FVector Location = Pawn->GetActorLocation();
		FRotator Rotation = Pawn->GetActorRotation();
		if (ReadTriple(*Player, TEXT("loc"), X, Y, Z)) { Location = FVector(X, Y, Z); }
		if (ReadTriple(*Player, TEXT("rot"), X, Y, Z)) { Rotation = FRotator(X, Y, Z); }
		Pawn->TeleportTo(Location, Rotation, /*bIsATest*/ false, /*bNoCheck*/ true);
	}

	// The pawn's own camera rig (spring arm / first-person) rebuilds the view from the control
	// rotation, which reproduces the pinned view as long as the rig has not changed since.
	const TSharedPtr<FJsonObject>* Camera = nullptr;
	if (Message->TryGetObjectField(TEXT("camera"), Camera) && ReadTriple(*Camera, TEXT("rot"), X, Y, Z))
	{
		PC->SetControlRotation(FRotator(X, Y, Z));
	}

	FString Preset;
	if (Message->TryGetStringField(TEXT("lightingPreset"), Preset) && !Preset.IsEmpty())
	{
		LightingPreset = FName(*Preset);
		OnLightingPresetRequested.Broadcast(LightingPreset);
	}

	// Let one frame run at the new pose, then freeze and report it.
	TWeakObjectPtr<UKHPinDebuggerSubsystem> WeakThis(this);
	World->GetTimerManager().SetTimerForNextTick([WeakThis]()
	{
		if (UKHPinDebuggerSubsystem* Self = WeakThis.Get())
		{
			Self->HandleSetPaused(true); // sends the sample and frame of the restored pose
		}
	});
}

void UKHPinDebuggerSubsystem::RequestGotoPin(const FString& PinId)
{
	FString Out;
	const TSharedRef<FKHJsonWriter> Writer = FKHJsonWriterFactory::Create(&Out);
	Writer->WriteObjectStart();
	Writer->WriteValue(TEXT("type"), TEXT("requestPin"));
	Writer->WriteValue(TEXT("id"), PinId);
	Writer->WriteObjectEnd();
	Writer->Close();
	SendText(Out);
}
