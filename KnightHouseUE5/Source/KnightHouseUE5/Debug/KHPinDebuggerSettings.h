#pragma once

#include "CoreMinimal.h"
#include "Engine/DeveloperSettings.h"
#include "KHPinDebuggerSettings.generated.h"

/** Project Settings > Game > Knight House Pin Debugger. Stored in Config/DefaultGame.ini. */
UCLASS(Config = Game, DefaultConfig, meta = (DisplayName = "Knight House Pin Debugger"))
class KNIGHTHOUSEUE5_API UKHPinDebuggerSettings : public UDeveloperSettings
{
	GENERATED_BODY()

public:
	/** Never active in Shipping builds, whatever this says. */
	UPROPERTY(Config, EditAnywhere, Category = "Pin Debugger")
	bool bEnabled = true;

	/** Where `khpin serve` listens (tools/pin-debugger). */
	UPROPERTY(Config, EditAnywhere, Category = "Pin Debugger")
	FString HarnessUrl = TEXT("ws://127.0.0.1:4410/game");

	/** Input / camera / delta samples per second. */
	UPROPERTY(Config, EditAnywhere, Category = "Pin Debugger", meta = (ClampMin = "1", ClampMax = "60"))
	int32 SampleHz = 30;

	/** Viewport frames per second. Each one reads the back buffer, so keep this low. */
	UPROPERTY(Config, EditAnywhere, Category = "Pin Debugger", meta = (ClampMin = "1", ClampMax = "15"))
	int32 FrameHz = 5;

	/** Frames are downscaled to this width before JPEG encoding. */
	UPROPERTY(Config, EditAnywhere, Category = "Pin Debugger", meta = (ClampMin = "160", ClampMax = "1280"))
	int32 FrameWidth = 480;

	UPROPERTY(Config, EditAnywhere, Category = "Pin Debugger", meta = (ClampMin = "30", ClampMax = "95"))
	int32 JpegQuality = 70;

	virtual FName GetCategoryName() const override { return TEXT("Game"); }
};
