#pragma once

#include "CoreMinimal.h"
#include "NativeGameplayTags.h"

// Ripple events the Consequence Director can return. The sidecar sends the tag string
// (e.g. "Event.CrowdSurge"); gameplay listens for the matching native tag.
namespace KHTags
{
	KNIGHTHOUSEUE5_API UE_DECLARE_GAMEPLAY_TAG_EXTERN(Event_KelseyHouseWarning);
	KNIGHTHOUSEUE5_API UE_DECLARE_GAMEPLAY_TAG_EXTERN(Event_CrowdSurge);
	KNIGHTHOUSEUE5_API UE_DECLARE_GAMEPLAY_TAG_EXTERN(Event_CrossGroupClash);
	KNIGHTHOUSEUE5_API UE_DECLARE_GAMEPLAY_TAG_EXTERN(Event_SpontaneousRoadTrip);
	KNIGHTHOUSEUE5_API UE_DECLARE_GAMEPLAY_TAG_EXTERN(Event_GrizzlyChaos);
}

// The four lighting presets every district is authored and reviewed under.
namespace KHLighting
{
	inline const FName GoldenHourPreGame(TEXT("Golden_Hour_PreGame"));
	inline const FName RagerNight11PM(TEXT("11PM_Rager_Night"));
	inline const FName Aftermath230AM(TEXT("230AM_Aftermath"));
	inline const FName SundayNoonRecovery(TEXT("Sunday_Noon_Recovery"));
}
