#include "KHGameMode.h"

#include "Cast/KHCastSubsystem.h"
#include "KnightHouseUE5.h"
#include "UI/SKHCharacterSelect.h"

#include "Engine/Engine.h"
#include "Engine/GameInstance.h"
#include "Engine/GameViewportClient.h"
#include "GameFramework/PlayerController.h"
#include "Widgets/SWeakWidget.h"

void AKHGameMode::PostLogin(APlayerController* NewPlayer)
{
	Super::PostLogin(NewPlayer);

	const UKHCastSubsystem* CastSubsystem = GetGameInstance() ? GetGameInstance()->GetSubsystem<UKHCastSubsystem>() : nullptr;
	if (CastSubsystem && NewPlayer && NewPlayer->IsLocalController() && !CastSubsystem->HasPlayerCharacter())
	{
		ShowCharacterSelect(NewPlayer);
	}
}

void AKHGameMode::ShowCharacterSelect(APlayerController* ForPlayer)
{
	UKHCastSubsystem* CastSubsystem = GetGameInstance() ? GetGameInstance()->GetSubsystem<UKHCastSubsystem>() : nullptr;
	UGameViewportClient* Viewport = GEngine ? GEngine->GameViewport.Get() : nullptr;
	if (!CastSubsystem || !Viewport || !ForPlayer || CharacterSelectWidget.IsValid())
	{
		return;
	}

	const TArray<FKHCharacterSeed> Choices = CastSubsystem->GetSelectableCharacters();
	if (Choices.IsEmpty())
	{
		UE_LOG(LogKnightHouse, Error, TEXT("Character select: cast_seed.json offers nobody to play as"));
		return;
	}

	const TSharedRef<SKHCharacterSelect> Picker = SNew(SKHCharacterSelect)
		.Characters(Choices)
		.HouseOwnerId(CastSubsystem->GetHouseOwnerId())
		.OnPicked(FKHOnCharacterPicked::CreateUObject(this, &AKHGameMode::HandleCharacterPicked, TWeakObjectPtr<APlayerController>(ForPlayer)));

	CharacterSelectWidget = SNew(SWeakWidget).PossiblyNullContent(Picker);
	Viewport->AddViewportWidgetContent(CharacterSelectWidget.ToSharedRef(), /*ZOrder*/ 100);

	// The world keeps running behind the picker, but the player cannot move until they choose.
	FInputModeUIOnly InputMode;
	InputMode.SetWidgetToFocus(Picker);
	InputMode.SetLockMouseToViewportBehavior(EMouseLockMode::DoNotLock);
	ForPlayer->SetInputMode(InputMode);
	ForPlayer->SetShowMouseCursor(true);
}

void AKHGameMode::HandleCharacterPicked(FName CharacterId, TWeakObjectPtr<APlayerController> ForPlayer)
{
	UKHCastSubsystem* CastSubsystem = GetGameInstance() ? GetGameInstance()->GetSubsystem<UKHCastSubsystem>() : nullptr;
	if (!CastSubsystem || !CastSubsystem->SelectPlayerCharacter(CharacterId))
	{
		return; // stay on the picker
	}
	// Spawning and possessing that character's pawn arrives with the MetaHuman cast (Milestone 2);
	// it should listen to UKHCastSubsystem::OnPlayerCharacterChanged.
	CloseCharacterSelect(ForPlayer.Get());
}

void AKHGameMode::CloseCharacterSelect(APlayerController* ForPlayer)
{
	if (CharacterSelectWidget.IsValid())
	{
		if (UGameViewportClient* Viewport = GEngine ? GEngine->GameViewport.Get() : nullptr)
		{
			Viewport->RemoveViewportWidgetContent(CharacterSelectWidget.ToSharedRef());
		}
		CharacterSelectWidget.Reset();
	}
	if (ForPlayer)
	{
		ForPlayer->SetInputMode(FInputModeGameOnly());
		ForPlayer->SetShowMouseCursor(false);
	}
}

void AKHGameMode::EndPlay(const EEndPlayReason::Type EndPlayReason)
{
	CloseCharacterSelect(nullptr);
	Super::EndPlay(EndPlayReason);
}
