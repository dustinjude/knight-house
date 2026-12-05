#pragma once

#include "CoreMinimal.h"
#include "Subsystems/GameInstanceSubsystem.h"
#include "Tickable.h"
#include "KHPinDebuggerSubsystem.generated.h"

class FJsonObject;
class FKHInputTap;
class IImageWrapperModule;
class IWebSocket;

DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FKHOnLightingPresetRequested, FName, Preset);

/** A relationship / chaos stat change, queued for the next replay sample. */
struct FKHPendingDelta
{
	FName Kind;
	FName Subject;
	FName Target;
	float Delta = 0.f;
};

/**
 * In-engine half of the 30 s spatial replay + world-space pin debugger (tools/pin-debugger).
 *
 * Streams to the harness over WebSocket: input / camera / stat-delta samples (SampleHz) and
 * small JPEG viewport frames (FrameHz). The harness keeps the rolling 30 s buffer and owns the
 * pins. On request from the harness this subsystem pauses the game, line-traces a clicked
 * viewport position into exact world coordinates, and restores a pinned camera pose.
 *
 * Development builds only. Protocol: tools/pin-debugger/README.md.
 */
UCLASS()
class KNIGHTHOUSEUE5_API UKHPinDebuggerSubsystem : public UGameInstanceSubsystem, public FTickableGameObject
{
	GENERATED_BODY()

public:
	// USubsystem
	virtual bool ShouldCreateSubsystem(UObject* Outer) const override;
	virtual void Initialize(FSubsystemCollectionBase& Collection) override;
	virtual void Deinitialize() override;

	// FTickableGameObject
	virtual void Tick(float DeltaTime) override;
	virtual TStatId GetStatId() const override;
	virtual bool IsTickableWhenPaused() const override { return true; }
	virtual bool IsTickableInEditor() const override { return false; }
	virtual ETickableTickType GetTickableTickType() const override { return IsTemplate() ? ETickableTickType::Never : ETickableTickType::Always; }
	virtual UWorld* GetTickableGameObjectWorld() const override;

	/**
	 * Call wherever a relationship or chaos stat changes (trust, loyalty, drama, houseHeat,
	 * partyEnergy, campusRep) so the change shows up in the replay log around a pin.
	 */
	UFUNCTION(BlueprintCallable, Category = "Knight House|Pin Debugger")
	void ReportDelta(FName Kind, FName Subject, FName Target, float Delta);

	/** The lighting manager calls this when it switches preset, so pins record it. */
	UFUNCTION(BlueprintCallable, Category = "Knight House|Pin Debugger")
	void SetLightingPreset(FName Preset) { LightingPreset = Preset; }

	UFUNCTION(BlueprintPure, Category = "Knight House|Pin Debugger")
	FName GetLightingPreset() const { return LightingPreset; }

	/** Fired when a pin is being reproduced; the lighting manager should switch to this preset. */
	UPROPERTY(BlueprintAssignable, Category = "Knight House|Pin Debugger")
	FKHOnLightingPresetRequested OnLightingPresetRequested;

	/** Console: KH.Pin.Goto KH-PIN-101 */
	void RequestGotoPin(const FString& PinId);

private:
	void Connect();
	void SendText(const FString& Text);
	void HandleMessage(const FString& Text);
	void HandleSetPaused(bool bPaused);
	void HandlePick(int32 RequestId, float U, float V);
	void HandleRestore(const TSharedPtr<FJsonObject>& Message);

	void SendHello();
	void SendSample();
	void RequestFrame();
	void OnScreenshotCaptured(int32 Width, int32 Height, const TArray<FColor>& Pixels);

	TSharedPtr<IWebSocket> Socket;
	TSharedPtr<FKHInputTap> InputTap;
	IImageWrapperModule* ImageWrapperModule = nullptr;
	FDelegateHandle ScreenshotHandle;

	TArray<FKHPendingDelta> PendingDeltas;
	FName LightingPreset;

	float SampleAccumulator = 0.f;
	float FrameAccumulator = 0.f;
	float ReconnectCountdown = 0.f;
	bool bFrameRequested = false;
	bool bEncodingFrame = false;
	bool bSendFrameNow = false;
};
